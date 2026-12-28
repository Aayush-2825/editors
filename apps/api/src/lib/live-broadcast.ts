/**
 * The workspace-wide live broadcast (ARCHITECTURE §6.3): after a change to a tenant route has
 * answered, say which kind of thing changed and in which projects. No ids of the thing and no
 * words: a reader fetches again, through `authorize`. Best effort.
 */
import type { WorkspaceEvent } from "@repo/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { authzOfRequest } from "../middleware/authz.js";

/** Chat has its own events; the rest change only what one person sees, or nothing yet. */
const QUIET = new Set(["channels", "messages", "dms", "inbox", "notifications", "notification-preferences", "me", "references", "dashboard", "guides-read"]);
const QUIET_ENDS = ["/read", "/sign", "/started", "/download-links"];

/** `tasks` of `/api/v1/workspace/tasks/:taskId`; null for a route that tells nobody. */
export function broadcastResource(method: string, route: string | undefined): string | null {
  if (!route || method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
  const [, after] = route.split("/api/v1/workspace/");
  if (!after || QUIET_ENDS.some((end) => after.endsWith(end))) return null;
  const parts = after.split("/");
  const resource = parts[0] === "portal" ? parts[1] : parts[0];
  return resource && /^[a-z-]{1,40}$/.test(resource) && !QUIET.has(resource) ? resource : null;
}

const named = (from: unknown): string[] => {
  const id = (from as { projectId?: unknown } | null | undefined)?.projectId;
  return typeof id === "string" && id !== "" ? [id] : [];
};

export function registerLiveBroadcast(app: FastifyInstance, publish: (event: WorkspaceEvent) => Promise<unknown>) {
  app.addHook("onResponse", async (request: FastifyRequest, reply) => {
    if (reply.statusCode < 200 || reply.statusCode >= 300) return;
    const resource = broadcastResource(request.method, request.routeOptions.url);
    if (!resource) return;
    try {
      const authz = await authzOfRequest(request);
      if (!authz) return;
      const projectIds = [...new Set([...authz.projectsSeen, ...named(request.params), ...named(request.body)])].slice(0, 50);
      await publish({ workspaceId: authz.repo.workspaceId, projectIds, resource });
    } catch (error) {
      request.log.error({ err: error }, "Failed to publish a workspace event.");
    }
  });
}
