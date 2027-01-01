import { HTTP_ENV } from "@/utils/config/http-env";
import { currentLocale } from "@/i18n/client";
import { httpMessages } from "./http-messages";
import { announceSubscriptionExpired } from "@/components/subscription/announce";

// Next.js extends RequestInit with `next` for server-side cache control.
type RequestOptions = Omit<RequestInit, "body"> & {
  // JSON, or FormData (a file upload) sent as it is
  body?: unknown;
  // "blob": the response is a file to save, not JSON
  // "response": the file and what its headers say
  responseType?: "json" | "blob" | "response";
  next?: {
    revalidate?: number | false;
    tags?: string[];
  };
};

// Controls how failed requests are retried before throwing.
type RetryConfig = {
  // Total number of attempts (first try + retries).
  attempts: number;
  // Base delay between attempts in milliseconds.
  delayMs: number;
  // "exponential" doubles the delay each attempt; "fixed" keeps it constant.
  backoff: "fixed" | "exponential";
};

const DEFAULT_RETRY: RetryConfig = {
  attempts: 3,
  delayMs: 300,
  backoff: "exponential",
};

// Thrown for non-2xx responses. `message` carries the backend's `detail`
// when there is one, so it can be shown to the user as is.
export class HttpError extends Error {
  constructor(
    message: string,
    public status: number,
    // stable code from {"error": "..."} bodies, e.g. "form_has_submissions"
    public code?: string,
    // dotted locations of Pydantic errors, e.g. "body.customer.email"
    public fields: string[] = [],
    // for errors made in the browser: the values of the `code`'s message, so
    // the page can show it in its language (API errors arrive translated)
    public params?: Record<string, string | number>
  ) {
    super(message);
    this.name = "HttpError";
  }
}

// Reads FastAPI's error body: {"detail": "msg", "error"?: "code"} for backend
// checks, or {"detail": [{"loc": [...], "msg": "Value error, ..."}]} for
// Pydantic validation.
export async function toHttpError(res: Response, fallback: string): Promise<HttpError> {
  let message: string | null = null;
  let code: string | undefined;
  const fields: string[] = [];
  try {
    const body = await res.json();
    const detail = body?.detail;
    if (typeof body?.error === "string") code = body.error;
    if (typeof detail === "string") message = detail;
    if (Array.isArray(detail)) {
      const msgs = detail
        .map((d) => (typeof d?.msg === "string" ? d.msg.replace(/^Value error, /, "") : null))
        .filter(Boolean);
      if (msgs.length > 0) message = msgs.join("; ");
      for (const d of detail) if (Array.isArray(d?.loc)) fields.push(d.loc.join("."));
    }
  } catch {
    // not JSON
  }
  return new HttpError(message ?? fallback, res.status, code, fields);
}

// Only reads are replayed: a write the server already applied before failing
// (e.g. a 502 from a proxy) must not run twice. 4xx is a decision, not a
// transient failure; 408/429 are the exceptions.
function isRetryable(status: number, method: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  return status >= 500 || status === 408 || status === 429;
}

// A 401 from these means "wrong password" or "no session", not "token
// expired": refreshing can't help, and the page handles it itself.
const NO_REFRESH_PATHS = ["/auth/employee/login", "/auth/refresh", "/auth/logout"];

// Pages that work without signing in; a dead session must not leave them.
const PUBLIC_PAGES = ["/login", "/forgot-password", "/reset-password", "/sso/", "/public/", "/kiosk"];

// The session is over on the server (refresh token expired, revoked, or
// pushed out by sign-ins elsewhere): forget the saved user, so the app
// doesn't look signed in, and go to the sign-in page.
function endSession(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem("permissions");
  localStorage.removeItem("user");
  const path = window.location.pathname;
  if (!PUBLIC_PAGES.some((p) => path.startsWith(p))) window.location.assign("/login");
}

export class HttpService {
  protected baseUrl: string;
  protected retryConfig: RetryConfig;

  // The refresh in flight, shared by every service: each refresh token works
  // once, so two services refreshing at the same moment would have the
  // second refused and its request fail.
  private static refreshPromise: Promise<void> | null = null;

  constructor(baseUrl?: string, retryConfig?: Partial<RetryConfig>) {
    this.baseUrl = baseUrl ?? HTTP_ENV.API_URL ?? "";
    this.retryConfig = { ...DEFAULT_RETRY, ...retryConfig };
  }

  /**
   * Called once when a 401 is received; the original request is retried afterward.
   * Posts to /auth/refresh so the backend can rotate the access cookie.
   * Throws if refresh fails so the original 401 propagates.
   */
  protected async onUnauthorized(): Promise<void> {
    const refresh = async () => {
      const res = await fetch(`${this.baseUrl}/auth/refresh`, {
        method: "POST",
        credentials: "include",
      });
      if (!res.ok) {
        throw new Error(`Refresh failed: ${res.status} ${res.statusText}`);
      }
    };
    // Tabs share the refresh cookie, so they take turns: a tab that waited
    // sends the cookie the tab before it just received, instead of the
    // used one (which the API refuses, ending the session).
    if (typeof navigator !== "undefined" && navigator.locks) {
      await navigator.locks.request("cx-auth-refresh", refresh);
      return;
    }
    await refresh();
  }

  /**
   * A new access token now: the units it carries are read when it's issued,
   * so a unit just added isn't in it yet. Never fails what it follows; the
   * old token goes on working.
   */
  protected async renewSession(): Promise<void> {
    if (!HttpService.refreshPromise) {
      HttpService.refreshPromise = this.onUnauthorized().finally(() => {
        HttpService.refreshPromise = null;
      });
    }
    try {
      await HttpService.refreshPromise;
    } catch {
      // the next request that needs a new token asks again
    }
  }

  protected async fetch<T>(
    path: string,
    options: RequestOptions = {},
    // Internal flag: true on the single automatic retry after a refresh.
    isRetryAfterRefresh = false
  ): Promise<T> {
    const { body, next, responseType, ...rest } = options;
    const url = `${this.baseUrl}${path}`;
    // the browser sets a multipart Content-Type (with its boundary) itself
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;

    // Serialize body and inject Content-Type only when a body is present.
    // Accept-Language: the API answers (errors included) in the page's language.
    const init: RequestInit & { next?: RequestOptions["next"] } = {
      credentials: "include",
      ...rest,
      headers: {
        "Accept-Language": currentLocale(),
        ...(body !== undefined && !isForm && { "Content-Type": "application/json" }),
        ...(rest.headers as Record<string, string> | undefined),
      },
      ...(body !== undefined && { body: isForm ? (body as FormData) : JSON.stringify(body) }),
      ...(next && { next }),
    };

    const { attempts, delayMs, backoff } = this.retryConfig;
    let lastError: Error | undefined;

    for (let attempt = 0; attempt < attempts; attempt++) {
      let res: Response;
      try {
        res = await fetch(url, init);
      } catch (err) {
        // stopped by the page itself: not a failure to explain
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        // no answer at all: offline, or the server can't be reached
        throw new HttpError(httpMessages().network, 0, "network");
      }

      // On 401, attempt a token refresh exactly once, then replay the request.
      // If this call is already the post-refresh retry, skip to avoid an infinite loop.
      // a kiosk tablet's 401 means it isn't paired (T2.10.18): no session to renew
      if (res.status === 401 && !isRetryAfterRefresh && !NO_REFRESH_PATHS.includes(path) && !path.startsWith("/public/kiosk")) {
        // Deduplicate: if another request already triggered a refresh, wait for it.
        if (!HttpService.refreshPromise) {
          HttpService.refreshPromise = this.onUnauthorized().finally(() => {
            HttpService.refreshPromise = null;
          });
        }

        try {
          await HttpService.refreshPromise;
        } catch {
          endSession();
          throw await toHttpError(res, httpMessages().server);
        }

        // Replay the original request once with the new credentials.
        return this.fetch<T>(path, options, true);
      }

      if (!res.ok) {
        lastError = await toHttpError(res, httpMessages().server);
        // an ended subscription refuses every write: say so wherever it happens
        if (res.status === 403 && (lastError as HttpError).code === "organisations.subscription_expired") {
          announceSubscriptionExpired(lastError.message);
        }

        if (!isRetryable(res.status, (init.method ?? "GET").toUpperCase())) {
          throw lastError;
        }

        // Don't wait after the last attempt.
        if (attempt < attempts - 1) {
          const wait =
            backoff === "exponential"
              ? delayMs * 2 ** attempt
              : delayMs;
          await new Promise((r) => setTimeout(r, wait));
        }

        continue;
      }

      // 204 No Content (e.g. every DELETE) has no body to parse.
      if (res.status === 204) return undefined as T;
      if (responseType === "blob") return res.blob() as Promise<T>;
      if (responseType === "response") return res as T;

      return res.json() as Promise<T>;
    }

    throw lastError;
  }

  protected get<T>(path: string, options?: Omit<RequestOptions, "method" | "body">) {
    return this.fetch<T>(path, { ...options, method: "GET" });
  }

  protected post<T>(path: string, body: unknown, options?: Omit<RequestOptions, "method" | "body">) {
    return this.fetch<T>(path, { ...options, method: "POST", body });
  }

  protected put<T>(path: string, body: unknown, options?: Omit<RequestOptions, "method" | "body">) {
    return this.fetch<T>(path, { ...options, method: "PUT", body });
  }

  protected patch<T>(path: string, body: unknown, options?: Omit<RequestOptions, "method" | "body">) {
    return this.fetch<T>(path, { ...options, method: "PATCH", body });
  }

  protected delete<T>(path: string, options?: Omit<RequestOptions, "method" | "body">) {
    return this.fetch<T>(path, { ...options, method: "DELETE" });
  }
}
