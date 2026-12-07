export type HostContext =
  | {
      mode: "control-plane";
      host: string;
      slug: null;
      appDomain: string;
      rootDomain: string;
    }
  | {
      mode: "tenant";
      host: string;
      slug: string;
      appDomain: string;
      rootDomain: string;
    };

const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const RESERVED_SUBDOMAINS = new Set([
  "app",
  "api",
  "ws",
  "www",
  "admin",
  "mail",
  "smtp",
]);

export function stripPort(hostOrAuthority: string | null | undefined): string {
  if (!hostOrAuthority) return "";
  const trimmed = hostOrAuthority.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const endBracket = trimmed.indexOf("]");
    return endBracket >= 0 ? trimmed.slice(0, endBracket + 1) : trimmed;
  }
  const colonIdx = trimmed.indexOf(":");
  return colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

export function isValidTenantSlug(slug: string): boolean {
  const normalized = slug.trim().toLowerCase();
  return SLUG_REGEX.test(normalized) && !RESERVED_SUBDOMAINS.has(normalized);
}

export function resolveHostContext(
  hostHeader: string | null | undefined,
  options?: {
    rootDomain?: string;
    appDomain?: string;
  },
): HostContext {
  const rootDomain = stripPort(
    options?.rootDomain ??
      process.env.ROOT_DOMAIN ??
      process.env.NEXT_PUBLIC_ROOT_DOMAIN ??
      "localhost",
  );
  const appDomain = stripPort(
    options?.appDomain ??
      process.env.APP_DOMAIN ??
      `app.${rootDomain}`,
  );
  const host = stripPort(hostHeader);

  if (
    !host ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === rootDomain ||
    host === appDomain ||
    host === `app.${rootDomain}`
  ) {
    return {
      mode: "control-plane",
      host: host || appDomain,
      slug: null,
      appDomain,
      rootDomain,
    };
  }

  const suffix = `.${rootDomain}`;
  if (host.endsWith(suffix)) {
    const candidate = host.slice(0, host.length - suffix.length);
    if (candidate && !candidate.includes(".") && isValidTenantSlug(candidate)) {
      return {
        mode: "tenant",
        host,
        slug: candidate,
        appDomain,
        rootDomain,
      };
    }
  }

  return {
    mode: "control-plane",
    host,
    slug: null,
    appDomain,
    rootDomain,
  };
}

export function buildWorkspaceOrigin(
  slug: string,
  currentOrigin?: string,
  rootDomainOverride?: string,
): string {
  const root = stripPort(
    rootDomainOverride ??
      process.env.NEXT_PUBLIC_ROOT_DOMAIN ??
      "localhost",
  );

  if (currentOrigin) {
    try {
      const parsed = new URL(currentOrigin);
      const portPart = parsed.port ? `:${parsed.port}` : "";
      return `${parsed.protocol}//${slug}.${root}${portPart}`;
    } catch {
      // fall through
    }
  }

  const protocol = root === "localhost" ? "http" : "https";
  const defaultPort = root === "localhost" ? ":3000" : "";
  return `${protocol}://${slug}.${root}${defaultPort}`;
}

export function buildControlPlaneOrigin(
  currentOrigin?: string,
  rootDomainOverride?: string,
  appDomainOverride?: string,
): string {
  const root = stripPort(
    rootDomainOverride ??
      process.env.NEXT_PUBLIC_ROOT_DOMAIN ??
      "localhost",
  );
  const appHost =
    stripPort(appDomainOverride) ||
    (root === "localhost" ? "localhost" : `app.${root}`);

  if (currentOrigin) {
    try {
      const parsed = new URL(currentOrigin);
      const portPart = parsed.port ? `:${parsed.port}` : "";
      return `${parsed.protocol}//${appHost}${portPart}`;
    } catch {
      // fall through
    }
  }

  const protocol = root === "localhost" ? "http" : "https";
  const defaultPort = root === "localhost" ? ":3000" : "";
  return `${protocol}://${appHost}${defaultPort}`;
}
