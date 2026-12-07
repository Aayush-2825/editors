import { z } from "zod";

export const RESERVED_WORKSPACE_SLUGS = [
  "www",
  "app",
  "api",
  "ws",
  "admin",
  "auth",
  "portal",
  "static",
  "cdn",
  "mail",
  "smtp",
  "internal",
  "health",
  "assets",
  "media",
  "billing",
  "status",
  "docs",
] as const;

const RESERVED_SLUG_SET = new Set<string>(RESERVED_WORKSPACE_SLUGS);

const WORKSPACE_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/;

export function isValidWorkspaceSlug(slug: string): boolean {
  if (!WORKSPACE_SLUG_REGEX.test(slug)) {
    return false;
  }
  if (slug.includes("--")) {
    return false;
  }
  return !RESERVED_SLUG_SET.has(slug);
}

export const workspaceSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Workspace slug must be at least 3 characters.")
  .max(63, "Workspace slug must be at most 63 characters.")
  .refine((value) => WORKSPACE_SLUG_REGEX.test(value), {
    message:
      "Workspace slug must use lowercase letters, numbers, and single hyphens, starting and ending with an alphanumeric character.",
  })
  .refine((value) => !value.includes("--"), {
    message: "Workspace slug cannot contain consecutive hyphens.",
  })
  .refine((value) => !RESERVED_SLUG_SET.has(value), {
    message: "This workspace slug is reserved.",
  });

function parseHttpUrlParts(
  input: string,
): { protocol: "http:" | "https:"; host: string; hostname: string; port: string | null } | null {
  const match = /^(https?):\/\/([^/?#]+)(?:[/?#]|$)/i.exec(input.trim());
  if (!match) return null;
  const protocolRaw = match[1]?.toLowerCase();
  const authority = match[2];
  if (!protocolRaw || !authority) return null;
  const protocol = protocolRaw === "https" ? "https:" : "http:";

  // Reject userinfo (`user:pass@host`) in origins
  if (authority.includes("@")) return null;

  const hostLower = authority.toLowerCase();
  let hostname = hostLower;
  let port: string | null = null;

  if (hostLower.startsWith("[")) {
    const closeIdx = hostLower.indexOf("]");
    if (closeIdx === -1) return null;
    hostname = hostLower.slice(0, closeIdx + 1);
    const after = hostLower.slice(closeIdx + 1);
    if (after.startsWith(":")) {
      const portStr = after.slice(1);
      if (!/^\d+$/.test(portStr)) return null;
      port = portStr;
    } else if (after.length > 0) {
      return null;
    }
  } else {
    const colonIdx = hostLower.indexOf(":");
    if (colonIdx !== -1) {
      hostname = hostLower.slice(0, colonIdx);
      const portStr = hostLower.slice(colonIdx + 1);
      if (!/^\d+$/.test(portStr)) return null;
      port = portStr;
    }
  }

  if (!hostname) return null;
  return { protocol, host: hostLower, hostname, port };
}

/**
 * Strips protocol (if passed), port, and trailing dot, returning a lowercase hostname.
 */
export function normalizeHostname(hostOrOrigin: string): string {
  const trimmed = hostOrOrigin.trim().toLowerCase();
  if (!trimmed) return "";

  let hostPart = trimmed;
  if (trimmed.includes("://")) {
    const parsed = parseHttpUrlParts(trimmed);
    if (!parsed) return "";
    hostPart = parsed.hostname;
  } else {
    // Strip path if any, then strip port (handling IPv6 brackets safely)
    const slashIdx = hostPart.indexOf("/");
    if (slashIdx !== -1) {
      hostPart = hostPart.slice(0, slashIdx);
    }
    if (hostPart.startsWith("[")) {
      const closeBracket = hostPart.indexOf("]");
      if (closeBracket !== -1) {
        hostPart = hostPart.slice(0, closeBracket + 1);
      }
    } else {
      const colonIdx = hostPart.indexOf(":");
      if (colonIdx !== -1) {
        hostPart = hostPart.slice(0, colonIdx);
      }
    }
  }

  return hostPart.replace(/\.+$/, "");
}

export function extractHostPort(hostHeader: string): string | null {
  const trimmed = hostHeader.trim();
  if (!trimmed) return null;
  if (trimmed.includes("://")) {
    return parseHttpUrlParts(trimmed)?.port ?? null;
  }
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx === -1) return null;
    const after = trimmed.slice(closeIdx + 1);
    return after.startsWith(":") ? after.slice(1) || null : null;
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx === -1) return null;
  return trimmed.slice(colonIdx + 1) || null;
}

export function isLocalhostHost(hostOrDomain: string): boolean {
  const hostname = normalizeHostname(hostOrDomain);
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname.endsWith(".localhost")
  );
}

/**
 * Returns the cookie domain for `crossSubDomainCookies`.
 * Returns `undefined` for `localhost` / `127.0.0.1` so browsers do not reject `Domain=.localhost`.
 * Returns `.rootDomain` for real domains (including `lvh.me` and production domains).
 */
export function getCrossSubdomainCookieDomain(rootDomain: string): string | undefined {
  const normalized = normalizeHostname(rootDomain).replace(/^\.+/, "");
  if (!normalized || isLocalhostHost(normalized)) {
    return undefined;
  }
  return `.${normalized}`;
}

export type TenantHostKind = "control_plane" | "tenant" | "api" | "realtime" | "unknown";

export interface TenantHostResolution {
  kind: TenantHostKind;
  slug: string | null;
  hostname: string;
}

export interface ParseTenantHostOptions {
  rootDomain: string;
  appDomain?: string;
  apiDomain?: string;
  realtimeDomain?: string;
}

/**
 * Resolves a request `Host` header into control plane vs `[slug].ROOT_DOMAIN` tenant.
 *
 * Examples:
 * - `localhost:3000` (rootDomain=`localhost`) -> `control_plane`
 * - `acme.localhost:3000` (rootDomain=`localhost`) -> `{ kind: "tenant", slug: "acme" }`
 * - `app.yourdomain.com` (rootDomain=`yourdomain.com`, appDomain=`app.yourdomain.com`) -> `control_plane`
 * - `acme.yourdomain.com` -> `{ kind: "tenant", slug: "acme" }`
 */
export function parseTenantHost(
  hostHeader: string,
  options: ParseTenantHostOptions,
): TenantHostResolution {
  const hostname = normalizeHostname(hostHeader);
  const rootDomain = normalizeHostname(options.rootDomain);
  const appDomain = options.appDomain ? normalizeHostname(options.appDomain) : "";
  const apiDomain = options.apiDomain ? normalizeHostname(options.apiDomain) : "";
  const realtimeDomain = options.realtimeDomain
    ? normalizeHostname(options.realtimeDomain)
    : "";

  if (!hostname || !rootDomain) {
    return { kind: "unknown", slug: null, hostname };
  }

  if (apiDomain && hostname === apiDomain) {
    return { kind: "api", slug: null, hostname };
  }

  if (realtimeDomain && hostname === realtimeDomain) {
    return { kind: "realtime", slug: null, hostname };
  }

  if (appDomain && hostname === appDomain) {
    return { kind: "control_plane", slug: null, hostname };
  }

  // Exact match on root domain (e.g., `localhost` or `yourdomain.com` when no separate appDomain)
  if (hostname === rootDomain || (isLocalhostHost(rootDomain) && hostname === "127.0.0.1")) {
    return { kind: "control_plane", slug: null, hostname };
  }

  // Single-level subdomain check: `<slug>.<rootDomain>`
  const suffix = `.${rootDomain}`;
  if (hostname.endsWith(suffix)) {
    const candidate = hostname.slice(0, hostname.length - suffix.length);
    // Reject multi-level subdomains (`a.b.rootDomain`)
    if (!candidate || candidate.includes(".")) {
      return { kind: "unknown", slug: null, hostname };
    }
    if (candidate === "api") {
      return { kind: "api", slug: null, hostname };
    }
    if (candidate === "ws") {
      return { kind: "realtime", slug: null, hostname };
    }
    if (candidate === "app") {
      return { kind: "control_plane", slug: null, hostname };
    }
    if (isValidWorkspaceSlug(candidate)) {
      return { kind: "tenant", slug: candidate, hostname };
    }
  }

  return { kind: "unknown", slug: null, hostname };
}

export interface BuildOriginOptions {
  rootDomain: string;
  protocol?: "http" | "https";
  port?: string | number | null;
}

export function buildTenantOrigin(slug: string, options: BuildOriginOptions): string {
  const rootDomain = normalizeHostname(options.rootDomain);
  const protocol = options.protocol ?? (isLocalhostHost(rootDomain) ? "http" : "https");
  const portSuffix = options.port ? `:${options.port}` : "";
  return `${protocol}://${slug.toLowerCase()}.${rootDomain}${portSuffix}`;
}

export function buildControlPlaneOrigin(
  options: BuildOriginOptions & { appDomain?: string },
): string {
  const rootDomain = normalizeHostname(options.rootDomain);
  const appDomain = options.appDomain ? normalizeHostname(options.appDomain) : "";
  const host =
    isLocalhostHost(rootDomain) || !appDomain ? rootDomain : appDomain;
  const protocol = options.protocol ?? (isLocalhostHost(host) ? "http" : "https");
  const portSuffix = options.port ? `:${options.port}` : "";
  return `${protocol}://${host}${portSuffix}`;
}

export interface TrustedOriginCheckOptions extends ParseTenantHostOptions {
  isActiveSlug?: (slug: string) => boolean;
}

/**
 * Validates an incoming Origin/URL synchronously against the control plane, API,
 * realtime, or an active tenant workspace subdomain.
 */
export function isTrustedWorkspaceOrigin(
  originOrUrl: string,
  options: TrustedOriginCheckOptions,
): boolean {
  const parsed = parseHttpUrlParts(originOrUrl);
  if (!parsed) {
    return false;
  }

  const rootIsLocal = isLocalhostHost(options.rootDomain);
  if (!rootIsLocal && parsed.protocol !== "https:") {
    return false;
  }

  const resolution = parseTenantHost(parsed.host, options);
  if (
    resolution.kind === "control_plane" ||
    resolution.kind === "api" ||
    resolution.kind === "realtime"
  ) {
    return true;
  }

  if (resolution.kind === "tenant" && resolution.slug) {
    return options.isActiveSlug ? options.isActiveSlug(resolution.slug) : true;
  }

  return false;
}
