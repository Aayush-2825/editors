import {
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  desc,
  eq,
  generateId,
  guideReads,
  studioGuides,
  createRepository,
  type Database,
} from "@repo/db";
import {
  canAuthorGuides,
  createGuideSchema,
  INTERNAL_TENANT_ROLES,
  updateGuideSchema,
  type WorkspaceRole,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import {
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";

export interface GuideRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const GUIDE_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

export function createGuideRoutes(deps: GuideRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  return async (app) => {
    app.get("/api/v1/workspace/guides", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, GUIDE_ROLES);

      const [guides, reads] = await Promise.all([
        repo
          .select()
          .from(studioGuides)
          .where(eq(studioGuides.workspaceId, ctx.workspaceId))
          .orderBy(desc(studioGuides.updatedAt)),
        repo
          .select({ guideId: guideReads.guideId })
          .from(guideReads)
          .where(
            and(
              eq(guideReads.workspaceId, ctx.workspaceId),
              eq(guideReads.userId, actor.userId),
            ),
          ),
      ]);

      const readSet = new Set(reads.map((r) => r.guideId));
      const unreadRequiredCount = guides.filter(
        (g) => g.isRequired && !readSet.has(g.id),
      ).length;

      return {
        guides: guides.map((g) => ({ ...g, isRead: readSet.has(g.id) })),
        unreadRequiredCount,
      };
    });

    app.post(
      "/api/v1/workspace/guides",
      {
        schema: {
          body: createGuideSchema,
        },
      },
      async (request, reply) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, GUIDE_ROLES);
        if (!canAuthorGuides(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only owners and project managers can author studio guides.",
          );
        }

        const [created] = await repo
          .insert(studioGuides)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            title: request.body.title,
            category: request.body.category,
            isRequired: request.body.isRequired,
            bodyMarkdown: request.body.bodyMarkdown,
            authorUserId: actor.userId,
          })
          .returning();

        return reply.status(201).send({ guide: created });
      },
    );

    app.patch(
      "/api/v1/workspace/guides/:guideId",
      {
        schema: {
          params: z.object({ guideId: z.string().min(1) }),
          body: updateGuideSchema,
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, GUIDE_ROLES);
        if (!canAuthorGuides(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Cannot edit studio guides.");
        }

        const [updated] = await repo
          .update(studioGuides)
          .set({
            ...(request.body.title !== undefined ? { title: request.body.title } : {}),
            ...(request.body.category !== undefined
              ? { category: request.body.category }
              : {}),
            ...(request.body.isRequired !== undefined
              ? { isRequired: request.body.isRequired }
              : {}),
            ...(request.body.bodyMarkdown !== undefined
              ? { bodyMarkdown: request.body.bodyMarkdown }
              : {}),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(studioGuides.id, request.params.guideId),
              eq(studioGuides.workspaceId, ctx.workspaceId),
            ),
          )
          .returning();

        if (!updated) {
          throw new ApiHttpError(404, "GUIDE_NOT_FOUND", "Guide not found.");
        }
        return { guide: updated };
      },
    );

    app.post(
      "/api/v1/workspace/guides/:guideId/read",
      {
        schema: {
          params: z.object({ guideId: z.string().min(1) }),
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx, GUIDE_ROLES);

        const [guide] = await repo
          .select({ id: studioGuides.id })
          .from(studioGuides)
          .where(eq(studioGuides.id, request.params.guideId))
          .limit(1);
        if (!guide) {
          throw new ApiHttpError(404, "GUIDE_NOT_FOUND", "Guide not found.");
        }

        const [existing] = await repo
          .select({ id: guideReads.id })
          .from(guideReads)
          .where(
            and(
              eq(guideReads.guideId, request.params.guideId),
              eq(guideReads.userId, actor.userId),
            ),
          )
          .limit(1);

        if (!existing) {
          await repo.insert(guideReads).values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            guideId: request.params.guideId,
            userId: actor.userId,
          });
        }
        return { ok: true };
      },
    );
  };
}
