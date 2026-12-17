import { requirePlatformAdmin, type AppAuth } from "@repo/auth";
import {
  accessRequests,
  and,
  auditLogs,
  desc,
  eq,
  generateId,
  gte,
  type Database,
} from "@repo/db";
import { createGlobalRepo } from "@repo/db/global";
import {
  accessRequestStatusSchema,
  createAccessRequestSchema,
  updateAccessRequestSchema,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ApiHttpError } from "../lib/errors.js";
import type { RateLimiter } from "../plugins/auth-rate-limit.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
} from "../middleware/auth-tenant.js";

export interface OnboardingRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  /** Adds the per-email limit (3 per hour) on top of the route's per-IP one. */
  limiter?: RateLimiter;
}

const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function createOnboardingRoutes(
  deps: OnboardingRoutesDeps,
): FastifyPluginAsyncZod {
  const globalRepo = createGlobalRepo(deps.db);

  return async (app) => {
    app.post(
      "/api/v1/public/access-requests",
      {
        config: {
          rateLimit: {
            max: 5,
            timeWindow: 60_000,
          },
        },
        schema: {
          body: createAccessRequestSchema,
        },
      },
      async (request, reply) => {
        const body = request.body;

        // One answer for every outcome (A9 review F): new, already pending, or
        // a bot that filled the honeypot. Nothing says which it was.
        const accepted = () => reply.status(202).send({ ok: true });

        if (body.website && body.website.trim().length > 0) return accepted();

        await deps.limiter?.checkEmail("access-request", body.email, { max: 3, windowMs: 60 * 60_000 });

        const since = new Date(Date.now() - DUPLICATE_WINDOW_MS);
        const [duplicate] = await globalRepo
          .select({ id: accessRequests.id })
          .from(accessRequests)
          .where(
            and(
              eq(accessRequests.email, body.email),
              eq(accessRequests.status, "pending"),
              gte(accessRequests.createdAt, since),
            ),
          )
          .limit(1);

        if (duplicate) return accepted();

        await globalRepo.insert(accessRequests).values({
          id: generateId(),
          name: body.name,
          email: body.email,
          agencyName: body.agencyName,
          teamSize: body.teamSize,
          buyingRoute: body.buyingRoute,
          message: body.message && body.message.length > 0 ? body.message : null,
          source: body.source,
        });

        return accepted();
      },
    );

    app.get(
      "/api/v1/platform/access-requests",
      {
        schema: {
          querystring: z.object({
            status: accessRequestStatusSchema.optional(),
            limit: z.coerce.number().int().min(1).max(200).default(50),
          }),
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        requirePlatformAdmin(actor);

        const rows = await globalRepo
          .select()
          .from(accessRequests)
          .where(
            request.query.status
              ? eq(accessRequests.status, request.query.status)
              : undefined,
          )
          .orderBy(desc(accessRequests.createdAt))
          .limit(request.query.limit);

        return { accessRequests: rows };
      },
    );

    app.patch(
      "/api/v1/platform/access-requests/:requestId",
      {
        schema: {
          params: z.object({ requestId: z.string().min(1) }),
          body: updateAccessRequestSchema,
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        requirePlatformAdmin(actor);

        const [existing] = await globalRepo
          .select()
          .from(accessRequests)
          .where(eq(accessRequests.id, request.params.requestId))
          .limit(1);
        if (!existing) {
          throw new ApiHttpError(
            404,
            "ACCESS_REQUEST_NOT_FOUND",
            "Access request not found.",
          );
        }

        const [updated] = await globalRepo
          .update(accessRequests)
          .set({
            status: request.body.status,
            reviewNote:
              request.body.reviewNote === undefined
                ? existing.reviewNote
                : request.body.reviewNote,
            reviewedByUserId: actor.userId,
            reviewedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(accessRequests.id, existing.id))
          .returning();

        if (!updated) {
          throw new ApiHttpError(
            500,
            "ACCESS_REQUEST_UPDATE_FAILED",
            "Could not update access request.",
          );
        }

        await globalRepo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: updated.workspaceId,
          actorUserId: actor.userId,
          action: "access_request.status_updated",
          targetType: "access_request",
          targetId: updated.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            from: existing.status,
            to: updated.status,
          },
        });

        return { accessRequest: updated };
      },
    );
  };
}
