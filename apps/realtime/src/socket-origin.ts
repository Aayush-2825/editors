/**
 * Which pages may open a Socket.IO connection. The browser sends the session cookie from any page,
 * so the origin is the only thing that tells ours from another's.
 */
import { parseTenantHost } from "@repo/shared";
import { isAllowedYjsOrigin, type YjsOriginConfig } from "./yjs-guard.js";

/**
 * Our own app and API, and a workspace that is there and not suspended: a subdomain alone does not
 * make a page ours. No `Origin` means no page of another site, which always sends one.
 */
export async function isAllowedSocketOrigin(
  origin: string | undefined,
  config: YjsOriginConfig,
  isWorkspaceActive: (slug: string) => Promise<boolean>,
): Promise<boolean> {
  if (!origin) return true;
  if (!isAllowedYjsOrigin(origin, config)) return false;
  const hostOf = (url: string) => new URL(url).host;
  const { slug } = parseTenantHost(hostOf(origin), {
    rootDomain: config.rootDomain,
    appDomain: hostOf(config.appUrl),
    apiDomain: hostOf(config.apiUrl),
    ...(config.realtimeDomain ? { realtimeDomain: config.realtimeDomain } : {}),
  });
  return slug ? isWorkspaceActive(slug) : true;
}
