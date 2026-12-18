import { NextResponse, type NextRequest } from "next/server";
import { isLinkErrorCode } from "./lib/auth-errors";
import { buildControlPlaneOrigin, resolveHostContext } from "./lib/tenant";

const HEALTH_PATH = "/api/health";
const PUBLIC_PREFIXES = [
  "/sign-in",
  "/auth/link-expired",
  "/accept-invite",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/share",
  "/request-access",
  "/terms",
  "/privacy",
  "/contact",
  "/api",
  "/_next",
  "/favicon.ico",
];

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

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
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const proto =
    (forwardedProto ? forwardedProto.split(",")[0]?.trim() : null) ??
    (request.nextUrl.protocol.replace(":", "") || "http");
  const currentOrigin = hostHeader
    ? `${proto}://${hostHeader}`
    : request.nextUrl.origin;
  const context = resolveHostContext(hostHeader);

  // Never let Better Auth or OAuth error callbacks land on the marketing site or home route.
  if (pathname === "/") {
    const authError = request.nextUrl.searchParams.get("error");
    if (authError) {
      const destPath = isLinkErrorCode(authError)
        ? "/auth/link-expired"
        : "/sign-in";
      const target = new URL(destPath, currentOrigin);
      target.searchParams.set("error", authError);
      return new NextResponse(null, {
        status: 307,
        headers: {
          Location: target.toString(),
        },
      });
    }
  }

  // Prevent tenant-scoped subdomains from accessing control-plane /admin routes directly.
  if (
    context.mode === "tenant" &&
    (pathname.startsWith("/admin") || pathname.startsWith("/request-access"))
  ) {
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

  const isPublicControlPlaneLanding =
    context.mode === "control-plane" && pathname === "/";

  // Redirect signed-out visitors on protected routes to /sign-in on the same origin.
  if (!isPublicPath(pathname) && !isPublicControlPlaneLanding) {
    const hasSessionCookie = Boolean(
      request.cookies.get("better-auth.session_token")?.value ||
        request.cookies.get("__Secure-better-auth.session_token")?.value,
    );
    if (!hasSessionCookie) {
      const target = new URL("/sign-in", currentOrigin);
      const returnTo = `${pathname}${request.nextUrl.search}`;
      if (returnTo && returnTo !== "/") {
        target.searchParams.set("redirect", returnTo);
      }
      return new NextResponse(null, {
        status: 307,
        headers: {
          Location: target.toString(),
        },
      });
    }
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
