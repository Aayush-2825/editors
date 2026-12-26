/**
 * Checks for the `/yjs` endpoint (SV1) that need no database: which paths and
 * origins may upgrade, what a document name looks like, and the size limits.
 */
import { isTrustedWorkspaceOrigin } from "@repo/shared";

export interface YjsLimits {
  /** Largest document state, in bytes. */
  readonly documentBytes: number;
  /** Largest single WebSocket message, in bytes. */
  readonly messageBytes: number;
  /** Most connections open on one document. */
  readonly connectionsPerDocument: number;
}

export const DEFAULT_YJS_LIMITS: YjsLimits = {
  documentBytes: 2 * 1024 * 1024,
  messageBytes: 1024 * 1024,
  connectionsPerDocument: 50,
};

/** Close codes the editor can show a reason for (the 4000 range is ours). */
export const CLOSE_FORBIDDEN = 4403;
export const CLOSE_DOCUMENT_TOO_LARGE = 4413;
/** The workspace was locked or unlocked. The editor connects again and is told what it may do now. */
export const CLOSE_WORKSPACE_STATUS = 4423;

/** Lowercase only: connections and documents are keyed by the raw name, so one script has one name. */
const SCRIPT_DOCUMENT = /^script:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** The script id of a document name, or null for any name that is not exactly `script:<uuid>`. */
export function parseScriptDocumentName(documentName: unknown): string | null {
  if (typeof documentName !== "string") return null;
  const match = SCRIPT_DOCUMENT.exec(documentName);
  return match ? match[1]! : null;
}

export type UpgradeRoute = "yjs" | "socket.io" | "unknown";

/** Where an upgrade request is headed. Socket.IO's own handler serves `/socket.io`. */
export function routeUpgrade(url: string | undefined): UpgradeRoute {
  let pathname: string;
  try {
    pathname = new URL(url ?? "/", "http://realtime.invalid").pathname;
  } catch {
    return "unknown";
  }
  if (pathname === "/yjs" || pathname === "/yjs/") return "yjs";
  if (pathname === "/socket.io" || pathname.startsWith("/socket.io/")) return "socket.io";
  return "unknown";
}

/** A `Host` header that names a host, with a port or without, and nothing else. */
export function isHost(host: string | undefined): boolean {
  if (host === undefined) return true;
  try {
    const url = new URL(`http://${host}/`);
    return url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash && !host.includes("/");
  } catch {
    return false;
  }
}

export interface YjsOriginConfig {
  readonly rootDomain: string;
  readonly appUrl: string;
  readonly apiUrl: string;
  readonly realtimeDomain?: string;
}

const originOf = (rawUrl: string): string | null => {
  try {
    return new URL(rawUrl).origin.toLowerCase();
  } catch {
    return null;
  }
};

/**
 * The origins the API already allows (`isAllowedCorsOrigin`): the app and API
 * origins, and a workspace's own subdomain. A request with no `Origin` is not
 * from a browser page and is let through; a page on another site always has one.
 */
export function isAllowedYjsOrigin(origin: string | undefined, config: YjsOriginConfig): boolean {
  if (!origin) return true;
  const normalized = originOf(origin);
  if (!normalized) return false;
  if (normalized === originOf(config.appUrl) || normalized === originOf(config.apiUrl)) return true;
  const hostOf = (rawUrl: string) => {
    try {
      return new URL(rawUrl).hostname;
    } catch {
      return "";
    }
  };
  return isTrustedWorkspaceOrigin(origin, {
    rootDomain: config.rootDomain,
    appDomain: hostOf(config.appUrl),
    apiDomain: hostOf(config.apiUrl),
    ...(config.realtimeDomain ? { realtimeDomain: config.realtimeDomain } : {}),
  });
}
