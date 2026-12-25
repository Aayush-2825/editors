import {
  isLocalhostHost,
  isTrustedWorkspaceOrigin,
  isValidWorkspaceSlug,
  normalizeHostname,
  parseTenantHost,
} from "@repo/shared";

export interface DomainConfig {
  nodeEnv: string;
  rootDomain: string;
  appDomain: string;
  apiDomain: string;
  realtimeDomain: string;
  appUrl: string;
  apiUrl: string;
}

export function stripPort(hostOrAuthority: string): string {
  return normalizeHostname(hostOrAuthority);
}

export function buildWorkspaceAppUrl(
  slug: string,
  config: Pick<DomainConfig, "appUrl" | "rootDomain">,
): string {
  const root = stripPort(config.rootDomain) || "localhost";
  try {
    const parsed = new URL(config.appUrl);
    const portPart = parsed.port ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${slug}.${root}${portPart}`;
  } catch {
    const protocol = root === "localhost" ? "http" : "https";
    const portPart = root === "localhost" ? ":3000" : "";
    return `${protocol}://${slug}.${root}${portPart}`;
  }
}

export function isValidTenantSlug(slug: string): boolean {
  return isValidWorkspaceSlug(slug.trim().toLowerCase());
}

export function extractTenantSlugFromHost(
  hostHeader: string | undefined,
  rootDomain: string,
): string | null {
  if (!hostHeader) {
    return null;
  }
  const resolution = parseTenantHost(hostHeader, { rootDomain });
  return resolution.kind === "tenant" ? resolution.slug : null;
}

export function extractTenantSlugFromOrigin(
  originHeader: string | undefined,
  rootDomain: string,
): string | null {
  if (!originHeader) {
    return null;
  }
  try {
    const parsed = new URL(originHeader);
    return extractTenantSlugFromHost(parsed.host, rootDomain);
  } catch {
    return null;
  }
}

/** The workspace a host is of, with our own hosts told apart by name: none of them is a workspace's. */
export function workspaceSlugOfHost(hostHeader: string | undefined, config: DomainConfig): string | null {
  return hostHeader ? parseTenantHost(hostHeader, config).slug : null;
}

export function isControlPlaneOrigin(origin: string, config: DomainConfig): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  for (const rawUrl of [config.appUrl, config.apiUrl]) {
    try {
      if (new URL(rawUrl).origin.toLowerCase() === parsed.origin.toLowerCase()) {
        return true;
      }
    } catch {
      // ignore invalid config URL
    }
  }

  const hostInfo = parseTenantHost(parsed.host, {
    rootDomain: config.rootDomain,
    appDomain: config.appDomain,
    apiDomain: config.apiDomain,
    realtimeDomain: config.realtimeDomain,
  });

  if (hostInfo.kind === "control_plane" || hostInfo.kind === "api") {
    return parsed.protocol === "https:" || config.nodeEnv !== "production" || isLocalhostHost(parsed.host);
  }

  return false;
}

export async function isAllowedCorsOrigin(
  origin: string | undefined,
  config: DomainConfig,
  isWorkspaceSlugActive: (slug: string) => Promise<boolean>,
): Promise<boolean> {
  if (!origin) {
    return true;
  }

  if (isControlPlaneOrigin(origin, config)) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (config.nodeEnv === "production" && parsed.protocol !== "https:") {
    return false;
  }

  const slug = extractTenantSlugFromHost(parsed.host, config.rootDomain);
  if (!slug) {
    return false;
  }

  const trustedShape = isTrustedWorkspaceOrigin(origin, {
    rootDomain: config.rootDomain,
    appDomain: config.appDomain,
    apiDomain: config.apiDomain,
    realtimeDomain: config.realtimeDomain,
  });

  if (!trustedShape) {
    return false;
  }

  return isWorkspaceSlugActive(slug);
}

export type CaddyDomainDecision =
  | { allowed: true; domain: string; kind: "control_plane" | "tenant"; slug?: string }
  | { allowed: false; domain: string; reason: string };

export async function evaluateCaddyDomain(
  rawDomain: string,
  config: DomainConfig,
  isWorkspaceSlugActive: (slug: string) => Promise<boolean>,
): Promise<CaddyDomainDecision> {
  const domain = normalizeHostname(rawDomain);
  if (!domain) {
    return { allowed: false, domain: "", reason: "missing_domain" };
  }

  const resolution = parseTenantHost(domain, {
    rootDomain: config.rootDomain,
    appDomain: config.appDomain,
    apiDomain: config.apiDomain,
    realtimeDomain: config.realtimeDomain,
  });

  if (
    resolution.kind === "control_plane" ||
    resolution.kind === "api" ||
    resolution.kind === "realtime"
  ) {
    return { allowed: true, domain, kind: "control_plane" };
  }

  if (resolution.kind === "tenant" && resolution.slug) {
    const active = await isWorkspaceSlugActive(resolution.slug);
    if (!active) {
      return { allowed: false, domain, reason: "workspace_not_active" };
    }
    return { allowed: true, domain, kind: "tenant", slug: resolution.slug };
  }

  return { allowed: false, domain, reason: "invalid_domain" };
}
