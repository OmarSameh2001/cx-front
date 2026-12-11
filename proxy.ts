import { NextResponse, type NextRequest } from "next/server";

// An organisation's own domain (T2.10.17) serves its public form links and
// nothing else: no sign-in page or app screens under another company's name.
// APP_HOSTS lists the app's own hosts (comma-separated); unset, every host is
// the app's, as when running locally.
const APP_HOSTS = (process.env.APP_HOSTS ?? "")
  .split(",")
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

const ON_ANY_HOST = /^\/public\/form\/[^/]+\/?$/;

/** forms.acme.com from "forms.acme.com:443"; [::1] stays bracketed. */
function hostname(header: string | null): string | null {
  const value = header?.trim().toLowerCase();
  if (!value) return null;
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1) || null;
  return value.split(":")[0] || null;
}

export function proxy(request: NextRequest) {
  if (APP_HOSTS.length === 0) return NextResponse.next();
  // the Host header, not nextUrl: under `next start` nextUrl.hostname is the
  // server's own name (localhost) whatever host the browser asked for
  const host = hostname(request.headers.get("host")) ?? request.nextUrl.hostname.toLowerCase();
  if (APP_HOSTS.includes(host) || ON_ANY_HOST.test(request.nextUrl.pathname)) {
    return NextResponse.next();
  }
  return new NextResponse("Not found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

export const config = {
  // the build's scripts, styles, images and the icon are served on every host
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
