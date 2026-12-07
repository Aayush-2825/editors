import { NextResponse, type NextRequest } from "next/server";
import { buildControlPlaneOrigin, resolveHostContext } from "./lib/tenant";

const HEALTH_PATH = "/api/health";

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Healthchecks must always bypass tenant host redirects and rewrites.
  if (pathname === HEALTH_PATH || pathname.startsWith(`${HEALTH_PATH}/`)) {
    return NextResponse.next();
  }

  const forwardedHost = request.headers.get("x-forwarded-host");
  const hostHeader =
    (forwardedHost ? forwardedHost.split(",")[0]?.trim() : null) ??
    request.headers.get("host");
  const context = resolveHostContext(hostHeader);

  // Prevent tenant-scoped subdomains from accessing control-plane /admin routes directly.
  if (context.mode === "tenant" && pathname.startsWith("/admin")) {
    const forwardedProto = request.headers.get("x-forwarded-proto");
    const proto =
      (forwardedProto ? forwardedProto.split(",")[0]?.trim() : null) ??
      (request.nextUrl.protocol.replace(":", "") || "http");
    const currentOrigin = hostHeader
      ? `${proto}://${hostHeader}`
      : request.nextUrl.origin;
    const controlOrigin = buildControlPlaneOrigin(currentOrigin);
    const target = new URL(`${pathname}${request.nextUrl.search}`, controlOrigin);

    // Return an explicit Location header so NextResponse.redirect never strips
    // the origin when request.nextUrl.origin defaults to localhost under `next start`.
    return new NextResponse(null, {
      status: 307,
      headers: {
        Location: target.toString(),
      },
    });
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete("x-tenant-mode");
  requestHeaders.delete("x-tenant-slug");
  requestHeaders.set("x-tenant-mode", context.mode);
  if (context.slug) {
    requestHeaders.set("x-tenant-slug", context.slug);
  }

  return NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
