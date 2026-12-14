import { NextResponse, type NextRequest } from "next/server";

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "host",
]);

export function getUpstreamApiOrigin(): string {
  return (
    process.env.API_URL ??
    process.env.NEXT_PUBLIC_API_URL ??
    "http://127.0.0.1:4000"
  ).replace(/\/+$/, "");
}

export function buildUpstreamProxyHeaders(request: NextRequest): Headers {
  const headers = new Headers();

  const passthroughHeaders = [
    "accept",
    "accept-language",
    "authorization",
    "content-type",
    "cookie",
    "idempotency-key",
    "origin",
    "referer",
    "user-agent",
    "x-workspace-slug",
  ];

  for (const name of passthroughHeaders) {
    const value = request.headers.get(name);
    if (value) {
      headers.set(name, value);
    }
  }

  const forwardedHost =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (forwardedHost) {
    headers.set("x-forwarded-host", forwardedHost);
  }

  const forwardedProto =
    request.headers.get("x-forwarded-proto") ??
    (request.nextUrl.protocol.replace(":", "") || "http");
  headers.set("x-forwarded-proto", forwardedProto);

  const clientIp = request.headers.get("x-forwarded-for");
  if (clientIp) {
    headers.set("x-forwarded-for", clientIp);
  }

  return headers;
}

export function extractSetCookies(headers: Headers): string[] {
  const withGetSetCookie = headers as Headers & {
    getSetCookie?: () => string[];
  };
  if (typeof withGetSetCookie.getSetCookie === "function") {
    return withGetSetCookie.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

export async function forwardApiRequest(
  request: NextRequest,
  upstreamPathPrefix: string,
  pathSegments: string[],
): Promise<NextResponse> {
  const joinedPath = pathSegments
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const pathSuffix = joinedPath ? `/${joinedPath}` : "";
  const upstreamUrl = `${getUpstreamApiOrigin()}${upstreamPathPrefix}${pathSuffix}${request.nextUrl.search}`;

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? await request.arrayBuffer() : undefined;

  const upstreamResponse = await fetch(upstreamUrl, {
    method,
    headers: buildUpstreamProxyHeaders(request),
    body: body && body.byteLength > 0 ? body : undefined,
    redirect: "manual",
  });

  const outHeaders = new Headers();
  upstreamResponse.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === "set-cookie") {
      return;
    }
    outHeaders.set(key, value);
  });

  for (const cookieHeader of extractSetCookies(upstreamResponse.headers)) {
    outHeaders.append("set-cookie", cookieHeader);
  }

  const isNullBodyStatus =
    upstreamResponse.status === 204 ||
    upstreamResponse.status === 205 ||
    upstreamResponse.status === 304;

  if (isNullBodyStatus) {
    return new NextResponse(null, {
      status: upstreamResponse.status,
      headers: outHeaders,
    });
  }

  const responseBuffer = await upstreamResponse.arrayBuffer();
  return new NextResponse(responseBuffer, {
    status: upstreamResponse.status,
    headers: outHeaders,
  });
}
