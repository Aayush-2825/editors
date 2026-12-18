import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export interface BetterAuthHandlerLike {
  handler: (request: Request) => Promise<Response>;
}

export interface RegisterBetterAuthOptions {
  auth: BetterAuthHandlerLike;
  basePath?: string;
  /**
   * Endpoints forwarded to the library, relative to `basePath`; `:name` is one
   * segment. Anything else under `basePath` answers 404 (default deny).
   */
  enabledPaths: readonly string[];
  onBeforeAuthRequest?: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  /** The least time a response may take (0 for none), to hide what the work was. */
  minimumResponseMs?: (request: FastifyRequest) => number;
}

/**
 * The path a URL parser resolves (`new URL().pathname`): the one Better Auth
 * routes on. The gate, the limiter and the response floor all use this.
 */
export function canonicalPathname(url: string): string {
  try {
    return new URL(url, "http://canonical.invalid").pathname;
  } catch {
    return "";
  }
}

/**
 * True for a raw path a URL parser would rewrite: dot segments, encoded dots,
 * slashes or backslashes, backslashes, `;` parameters and empty segments.
 * Such a path could reach the library as one endpoint while our checks saw
 * another, so it is refused outright.
 */
export function isNonCanonicalPath(rawUrl: string): boolean {
  const path = rawUrl.split("?")[0] ?? "";
  return (
    /(^|\/)\.{1,2}(\/|$)/.test(path) ||
    /%2e|%2f|%5c/i.test(path) ||
    path.includes("\\") ||
    path.includes(";") ||
    path.includes("//")
  );
}

function pathPattern(paths: readonly string[]): RegExp {
  const alternatives = paths.map((path) =>
    path
      .split("/")
      .map((segment) => (segment.startsWith(":") ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      .join("/"),
  );
  return new RegExp(`^(?:${alternatives.join("|")})$`);
}

/**
 * A host (and optional port) and nothing else: DNS labels or a bracketed IPv6
 * literal. No `/`, `?`, `#`, `@`, `\\`, whitespace or control character, so a
 * host can never carry a path, query, fragment or userinfo into the URL.
 */
const HOST_PATTERN =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;

export function isValidHost(host: string): boolean {
  return host.length <= 255 && HOST_PATTERN.test(host);
}

/**
 * The URL Better Auth routes on. The path and query are the request's own;
 * the origin comes from a strictly validated host, never from raw header text.
 * Returns null for any host, forwarded host or protocol that is not well formed
 * (the caller answers 400): a forged `X-Forwarded-Host` such as
 * `localhost:3000/api/auth/sign-in/email?` would otherwise make the library
 * see a different endpoint than the gate and the limiter did.
 */
export function buildRequestUrl(request: FastifyRequest): string | null {
  const forwardedProto = request.headers["x-forwarded-proto"];
  const proto = (
    typeof forwardedProto === "string" ? forwardedProto.split(",")[0]?.trim() || request.protocol : request.protocol
  ).toLowerCase();
  if (proto !== "http" && proto !== "https") return null;

  // Every entry of a forwarded host list and the Host header must be well
  // formed, not only the one used: the whole header is passed on to the library.
  const forwardedHost = request.headers["x-forwarded-host"];
  const forwarded = typeof forwardedHost === "string" ? forwardedHost.split(",").map((part) => part.trim()) : [];
  const hostHeader = request.headers.host;
  if (forwarded.some((part) => !isValidHost(part))) return null;
  if (typeof hostHeader === "string" && hostHeader !== "" && !isValidHost(hostHeader)) return null;

  const host = forwarded[0] || hostHeader || request.hostname || "localhost";
  if (!isValidHost(host)) return null;

  const raw = request.raw.url ?? request.url;
  let url: URL;
  let expectedOrigin: string;
  try {
    const base = new URL(`${proto}://${host}`);
    expectedOrigin = base.origin;
    url = new URL(raw, base);
  } catch {
    return null;
  }
  // Defence in depth: the URL must still be the host and path that came in.
  if (url.origin !== expectedOrigin || url.pathname !== canonicalPathname(raw)) return null;
  return url.href;
}

function buildWebHeaders(request: FastifyRequest): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) {
    if (value === undefined) {
      continue;
    }
    // Let Request recalculate content-length when body is re-serialized
    if (key.toLowerCase() === "content-length") {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else {
      headers.set(key, String(value));
    }
  }
  // Better Auth reads the client IP from these headers (session rows, audit).
  // Hand it the address Fastify resolved through the trusted proxy hops only,
  // so a client cannot write its own.
  headers.delete("x-real-ip");
  headers.set("x-forwarded-for", request.ip);
  return headers;
}

function serializeRequestBody(request: FastifyRequest): RequestInit["body"] {
  if (request.method === "GET" || request.method === "HEAD") {
    return undefined;
  }
  if (request.body === undefined || request.body === null) {
    return undefined;
  }
  if (typeof request.body === "string") {
    return request.body;
  }
  if (request.body instanceof Uint8Array) {
    return Buffer.from(request.body);
  }
  return JSON.stringify(request.body);
}

export function extractSetCookieHeaders(headers: Headers): string[] {
  const headersWithGetSetCookie = headers as Headers & {
    getSetCookie?: () => string[];
  };

  if (typeof headersWithGetSetCookie.getSetCookie === "function") {
    return headersWithGetSetCookie.getSetCookie();
  }

  const fallback = headers.get("set-cookie");
  return fallback ? [fallback] : [];
}

export async function forwardWebResponseToFastify(
  response: Response,
  reply: FastifyReply,
): Promise<void> {
  reply.status(response.status);

  const setCookies = extractSetCookieHeaders(response.headers);
  if (setCookies.length > 0) {
    // Fastify accepts string[] for multi-value Set-Cookie headers so session_token
    // and session_data cookies are never overwritten.
    reply.header("set-cookie", setCookies);
  }

  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") {
      return;
    }
    reply.header(key, value);
  });

  if (!response.body) {
    await reply.send(null);
    return;
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (
    contentType.includes("application/json") ||
    contentType.startsWith("text/") ||
    contentType === ""
  ) {
    const text = await response.text();
    await reply.send(text);
    return;
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  await reply.send(buffer);
}

function decodeSafely(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function registerBetterAuthRoutes(
  app: FastifyInstance,
  options: RegisterBetterAuthOptions,
): void {
  const basePath = (options.basePath ?? "/api/auth").replace(/\/$/, "");
  const enabled = pathPattern(options.enabledPaths);
  const underBase = (path: string) => {
    const lower = path.toLowerCase();
    return lower === basePath || lower.startsWith(`${basePath}/`) || lower.startsWith(`${basePath}\\`) || lower.startsWith(`${basePath};`);
  };

  // Before routing: Fastify matches the raw path, Better Auth the parsed one.
  // Anything under the auth base that is not exactly a kept endpoint is a 404.
  app.addHook("onRequest", async (request, reply) => {
    const raw = request.raw.url ?? "";
    const canonical = canonicalPathname(raw);
    const rawPath = raw.split("?")[0] ?? "";
    if (!underBase(rawPath) && !underBase(canonical) && !underBase(decodeSafely(rawPath))) return;
    if (isNonCanonicalPath(raw) || !canonical.startsWith(`${basePath}/`) || !enabled.test(canonical.slice(basePath.length))) {
      return reply.callNotFound();
    }
  });

  const handleAuth = async (request: FastifyRequest, reply: FastifyReply) => {
    // First, before the limiter: the URL Better Auth will see must match the
    // path the limiter and the gate saw, or the request is refused.
    const url = buildRequestUrl(request);
    if (url === null) {
      return reply.status(400).send({ code: "INVALID_HOST", message: "The request host is not valid." });
    }
    if (options.onBeforeAuthRequest) {
      await options.onBeforeAuthRequest(request, reply);
      if (reply.sent) {
        return;
      }
    }

    const startedAt = Date.now();
    const headers = buildWebHeaders(request);
    const body = serializeRequestBody(request);

    const webRequest = new Request(url, {
      method: request.method,
      headers,
      body,
    });

    const response = await options.auth.handler(webRequest);
    const floor = options.minimumResponseMs?.(request) ?? 0;
    const remaining = floor - (Date.now() - startedAt);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    await forwardWebResponseToFastify(response, reply);
  };

  // No OPTIONS route: `@fastify/cors` answers real preflights before routing,
  // and any other OPTIONS is a 404 that no limiter or library ever sees.
  app.route({
    method: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    url: `${basePath}`,
    config: { rateLimit: false },
    handler: handleAuth,
  });

  app.route({
    method: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    url: `${basePath}/*`,
    config: { rateLimit: false },
    handler: handleAuth,
  });
}
