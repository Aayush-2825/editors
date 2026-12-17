import type { AppAuth } from "@repo/auth";
import {
  and,
  desc,
  eq,
  generateId,
  guideReads,
  studioGuides,
  type Database,
} from "@repo/db";
import {
  createGuideSchema,
  updateGuideSchema,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { requireWorkspaceAuthz } from "../middleware/authz.js";

export interface GuideRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

export function createGuideRoutes(deps: GuideRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/workspace/guides", async (request) => {
      const { repo, workspaceId, userId, _perm } = await requireWorkspaceAuthz(deps, request, "view_studio");

      const [guides, reads] = await Promise.all([
        repo
          .select()
          .from(studioGuides)
          .where(eq(studioGuides.workspaceId, workspaceId))
          .orderBy(desc(studioGuides.updatedAt)),
        repo
          .select({ guideId: guideReads.guideId })
          .from(guideReads)
          .where(
            and(
              eq(guideReads.workspaceId, workspaceId),
              eq(guideReads.userId, userId),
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
        _perm,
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
        const { repo, workspaceId, userId } = await requireWorkspaceAuthz(deps, request, "manage_guides");
        
        const [created] = await repo
          .insert(studioGuides)
          .values({
            id: generateId(),
            workspaceId,
            title: request.body.title,
            category: request.body.category,
            isRequired: request.body.isRequired,
            bodyMarkdown: request.body.bodyMarkdown,
            authorUserId: userId,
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
        const { repo, workspaceId } = await requireWorkspaceAuthz(deps, request, "manage_guides");
        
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
              eq(studioGuides.workspaceId, workspaceId),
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
        const { repo, workspaceId, userId } = await requireWorkspaceAuthz(deps, request, "view_studio");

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
              eq(guideReads.userId, userId),
            ),
          )
          .limit(1);

        if (!existing) {
          await repo.insert(guideReads).values({
            id: generateId(),
            workspaceId,
            guideId: request.params.guideId,
            userId: userId,
          });
        }
        return { ok: true };
      },
    );
  };
}
