/**
 * How the caller likes to see each list (HUB-PLAN §2.1). Their own row in this
 * workspace, locked alone; it is no change to the workspace, so no audit row.
 */
import type { AppAuth } from "@repo/auth";
import { actorUserId } from "@repo/authz";
import { and, eq, userViewPreferences, type Database } from "@repo/db";
import { STORED_VIEW_PREFERENCE_SCOPES, viewPreferenceSchemas } from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface ViewPreferenceRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const PATH = "/api/v1/workspace/me/view-preferences/:scope";
const params = z.object({ scope: z.enum(STORED_VIEW_PREFERENCE_SCOPES) });

export function createViewPreferenceRoutes(deps: ViewPreferenceRoutesDeps): FastifyPluginAsyncZod {
  /** Any member or client, about their own row. */
  async function caller(request: FastifyRequest, action: "view" | "save_view_preferences") {
    const authz = await requireRequestAuthz(deps, request);
    const id = authz.repo.workspaceId;
    await (action === "view" ? authz.authorize({ kind: "workspace", id }, action) : authz.authorize({ kind: "own_view", id }, action));
    return { repo: authz.repo, userId: actorUserId(authz.actor)! };
  }

  return async (app) => {
    app.get(PATH, { schema: { params } }, async (request) => {
      const { repo, userId } = await caller(request, "view");
      const { scope } = request.params;
      const [saved] = await repo
        .select({ prefs: userViewPreferences.prefs })
        .from(userViewPreferences)
        .where(and(eq(userViewPreferences.userId, userId), eq(userViewPreferences.scope, scope)))
        .limit(1);
      return { scope, prefs: saved?.prefs ?? {} };
    });

    app.put(PATH, { schema: { params, body: z.record(z.string(), z.unknown()) } }, async (request) => {
      const { repo, userId } = await caller(request, "save_view_preferences");
      const { scope } = request.params;
      const parsed = viewPreferenceSchemas[scope].safeParse(request.body);
      if (!parsed.success) throw new ApiHttpError(422, "INVALID_PREFERENCES", "This list has no such setting.");
      const set = { prefs: parsed.data, updatedAt: new Date() };
      await repo
        .insert(userViewPreferences)
        .values({ workspaceId: repo.workspaceId, userId, scope, ...set })
        .onConflictDoUpdate({ target: [userViewPreferences.workspaceId, userViewPreferences.userId, userViewPreferences.scope], set });
      return { scope, prefs: parsed.data };
    });
  };
}
