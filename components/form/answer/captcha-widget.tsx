"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { CaptchaWidget as CaptchaConfig } from "@/dto/public/public";
import { LoadingLabel } from "@/components/loading/loading-label";

// The CAPTCHA a public form asks for (T2.2.6). The server names the provider
// and its site key; each provider's script renders its widget into a box and
// calls back with a one-time token, sent with the response. To add a
// provider, add it here and to cx-api's common/services/captcha.py.

interface RenderApi {
  render: (el: HTMLElement, options: Record<string, unknown>) => string | number;
  reset?: (id?: string | number) => void;
  remove?: (id?: string | number) => void;
  ready?: (cb: () => void) => void;
}

const PROVIDERS: Record<string, { src: string; global: string }> = {
  turnstile: { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", global: "turnstile" },
  hcaptcha: { src: "https://js.hcaptcha.com/1/api.js?render=explicit", global: "hcaptcha" },
  recaptcha: { src: "https://www.google.com/recaptcha/api.js?render=explicit", global: "grecaptcha" },
};

const loading = new Map<string, Promise<void>>();

function loadScript(src: string): Promise<void> {
  const known = loading.get(src);
  if (known) return known;
  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading.delete(src);
      reject(new Error("captcha script failed to load"));
    };
    document.head.appendChild(script);
  });
  loading.set(src, promise);
  return promise;
}

// the script defines its global a moment after loading
async function api(global: string): Promise<RenderApi> {
  for (let i = 0; i < 50; i++) {
    const found = (window as unknown as Record<string, RenderApi | undefined>)[global];
    if (found?.render) {
      if (found.ready) await new Promise<void>((r) => found.ready!(r));
      return found;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("captcha didn't start");
}

/**
 * Renders the widget and reports its token (null when it expires or
 * fails). Tokens work once: change `resetKey` after each send to get a new one.
 */
export default function CaptchaWidget({
  config,
  onToken,
  resetKey = 0,
}: {
  config: CaptchaConfig;
  onToken: (token: string | null) => void;
  resetKey?: number;
}) {
  const t = useTranslations("publicForm");
  const box = useRef<HTMLDivElement>(null);
  const tokenCallback = useRef(onToken);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    tokenCallback.current = onToken;
  }, [onToken]);

  useEffect(() => {
    const provider = PROVIDERS[config.provider];
    const el = box.current;
    if (!provider || !el) return;
    let cancelled = false;
    let widgetId: string | number | undefined;
    let widgetApi: RenderApi | undefined;
    tokenCallback.current(null);
    (async () => {
      try {
        await loadScript(provider.src);
        widgetApi = await api(provider.global);
        if (cancelled) return;
        el.innerHTML = "";
        widgetId = widgetApi.render(el, {
          sitekey: config.site_key,
          callback: (token: string) => tokenCallback.current(token),
          "expired-callback": () => tokenCallback.current(null),
          "error-callback": () => tokenCallback.current(null),
        });
        setState("ready");
      } catch {
        if (!cancelled) setState("failed");
      }
    })();
    return () => {
      cancelled = true;
      try {
        if (widgetId !== undefined) (widgetApi?.remove ?? widgetApi?.reset)?.(widgetId);
      } catch {
        // the widget is already gone
      }
      el.innerHTML = "";
    };
  }, [config.provider, config.site_key, resetKey]);

  if (!PROVIDERS[config.provider]) return null;
  return (
    <div className="flex flex-col gap-1">
      {state === "loading" && (
        <span className="text-xs text-muted-foreground">
          <LoadingLabel label={t("captchaLoading")} />
        </span>
      )}
      {state === "failed" && <span className="text-xs text-destructive">{t("captchaFailed")}</span>}
      <div ref={box} />
    </div>
  );
}
