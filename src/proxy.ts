import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isObservabilityTunnelPath } from "@/observability/tunnel";

const LEGACY_HOST = "sushinaa-menu.vercel.app";
const ADMIN_HOST = "admin.sushinaa.qa";
const MENU_ORIGIN = "https://menu.sushinaa.qa";

function requestHost(request: NextRequest) {
  return (request.headers.get("host") ?? "")
    .split(",")[0]
    .trim()
    .toLowerCase()
    .split(":")[0];
}

/**
 * Next's default `trailingSlash: false`.
 * Returns the no-slash path, or null when this request must not 308.
 */
function pageTrailingSlashTarget(pathname: string): string | null {
  if (isObservabilityTunnelPath(pathname)) return null;
  if (pathname === "/" || !pathname.endsWith("/")) return null;
  const stripped = pathname.replace(/\/+$/, "");
  return stripped || "/";
}

/** One leading slash. `//evil.com` and `/\evil.com` must not become a new host. */
function safeRelativePath(path: string): string {
  const collapsed = path.replace(/^[/\\]+/, "/");
  return collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
}

function sameOriginUrl(
  path: string,
  search: string,
  request: NextRequest,
): URL {
  const origin = request.nextUrl.origin;
  const dest = new URL(safeRelativePath(path) + search, origin);
  if (dest.origin !== origin) return new URL(`${origin}/`);
  return dest;
}

/**
 * Host routing:
 * - legacy vercel.app → 301 to menu.sushinaa.qa
 * - admin.sushinaa.qa → CMS at `/` (rewrite to /admin); `/admin` URLs canonicalize away
 * - any other path ending in `/` → 308 to the no-slash path
 */
export function proxy(request: NextRequest) {
  const host = requestHost(request);
  const { pathname, search } = request.nextUrl;

  if (host === LEGACY_HOST) {
    const dest = new URL(safeRelativePath(pathname) + search, MENU_ORIGIN);
    return NextResponse.redirect(dest, 301);
  }

  if (host === ADMIN_HOST) {
    if (pathname === "/admin" || pathname.startsWith("/admin/")) {
      const stripped = pathname.slice("/admin".length) || "/";
      return NextResponse.redirect(
        sameOriginUrl(stripped, search, request),
        308,
      );
    }
    if (pathname === "/" || pathname === "/login") {
      const url = request.nextUrl.clone();
      url.pathname = pathname === "/" ? "/admin" : "/admin/login";
      return NextResponse.rewrite(url);
    }
  }

  const canonical = pageTrailingSlashTarget(pathname);
  if (canonical) {
    return NextResponse.redirect(
      sameOriginUrl(canonical, search, request),
      308,
    );
  }

  return NextResponse.next();
}

// Static literal required by Next.js build-time matcher analysis; keep aligned with OBSERVABILITY_TUNNEL_PATH.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|monitoring(?:/|$)|sentry-tunnel(?:/|$)).*)",
  ],
};
