import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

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

function isPosApiPath(pathname: string) {
  return pathname === "/api/pos" || pathname.startsWith("/api/pos/");
}

/**
 * OXiPOS may POST with a trailing slash. A 308 would drop the body, so rewrite
 * both forms onto the same handler.
 */
export function rewritePosTrailingSlash(pathname: string): string | null {
  if (!isPosApiPath(pathname)) return null;
  if (!pathname.endsWith("/") || pathname === "/api/pos/") return null;
  return pathname.replace(/\/+$/, "");
}

/**
 * Next's default `trailingSlash: false` for every path that is not the POS API.
 * Returns the no-slash path, or null when this request must not 308.
 */
function pageTrailingSlashTarget(pathname: string): string | null {
  if (isPosApiPath(pathname)) return null;
  if (pathname === "/" || !pathname.endsWith("/")) return null;
  const stripped = pathname.replace(/\/+$/, "");
  return stripped || "/";
}

/**
 * Collapse leading slashes/backslashes so `new URL(path, base)` cannot leave the host
 * via a path like `//evil.com` or `/\\evil.com`.
 */
export function safeRelativePath(path: string): string {
  const collapsed = path.replace(/^[/\\]+/, "/");
  return collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
}

function sameOriginUrl(path: string, search: string, request: NextRequest): URL {
  const dest = new URL(safeRelativePath(path) + search, request.url);
  if (dest.origin !== request.nextUrl.origin) {
    return new URL(safeRelativePath(path) + search, request.nextUrl.origin);
  }
  return dest;
}

/**
 * Host routing:
 * - legacy vercel.app → 301 to menu.sushinaa.qa
 * - admin.sushinaa.qa → CMS at `/` (rewrite to /admin); `/admin` URLs canonicalize away
 * - `/api/pos/…/` → rewrite without trailing slash (no redirect)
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
      return NextResponse.redirect(sameOriginUrl(stripped, search, request), 308);
    }
    if (pathname === "/" || pathname === "/login") {
      const url = request.nextUrl.clone();
      url.pathname = pathname === "/" ? "/admin" : "/admin/login";
      return NextResponse.rewrite(url);
    }
  }

  const posPath = rewritePosTrailingSlash(pathname);
  if (posPath) {
    // Build a fresh URL. NextURL.clone() keeps a trailing slash on pathname.
    return NextResponse.rewrite(sameOriginUrl(posPath, search, request));
  }

  const canonical = pageTrailingSlashTarget(pathname);
  if (canonical) {
    return NextResponse.redirect(sameOriginUrl(canonical, search, request), 308);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
