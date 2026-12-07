import { requirePlatformAdmin, type AppAuth, type SendAuthEmailFn } from "@repo/auth";
import {
  auditLogs,
  DEFAULT_PLAN_CONFIG,
  desc,
  eq,
  generateId,
  invitations,
  sql,
  workspaceMembers,
  workspaces,
  type Database,
} from "@repo/db";
import {
  createWorkspaceSchema,
  setupFeeStatusSchema,
  updateWorkspaceStatusSchema,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
} from "../middleware/auth-tenant.js";
import type { WorkspaceSlugCache } from "../services/workspace-cache.js";

export interface PlatformRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  workspaceCache: WorkspaceSlugCache;
  sendEmail: SendAuthEmailFn;
}

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function createPlatformRoutes(deps: PlatformRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.post(
      "/api/v1/platform/workspaces",
      {
        schema: {
          body: createWorkspaceSchema,
        },
      },
      async (request, reply) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        requirePlatformAdmin(actor);

        const body = request.body;
        const [existing] = await deps.db
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.slug, body.slug))
          .limit(1);

        if (existing) {
          throw new ApiHttpError(
            409,
            "WORKSPACE_SLUG_EXISTS",
            `Workspace slug "${body.slug}" is already taken.`,
          );
        }

        const workspaceId = generateId();
        const invitationId = generateId();
        const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
        const ipAddress = getClientIp(request);
        const userAgent = getUserAgent(request);

        const created = await deps.db.transaction(async (tx) => {
          const [workspace] = await tx
            .insert(workspaces)
            .values({
              id: workspaceId,
              name: body.name,
              slug: body.slug,
              status: "active",
              planConfig: body.planConfig ?? DEFAULT_PLAN_CONFIG,
              setupFeeStatus: body.setupFeeStatus,
              payoutsEnabled: body.payoutsEnabled,
            })
            .returning();

          const [ownerInvitation] = await tx
            .insert(invitations)
            .values({
              id: invitationId,
              workspaceId,
              email: body.ownerEmail,
              role: "agency_owner",
              status: "pending",
              expiresAt,
              inviterId: actor.userId,
              employmentType: "in_house",
              clientId: null,
              projectIds: [],
            })
            .returning();

          await tx.insert(auditLogs).values([
            {
              id: generateId(),
              workspaceId,
              actorUserId: actor.userId,
              action: "workspace.created",
              targetType: "workspace",
              targetId: workspaceId,
              ipAddress,
              userAgent,
              metadata: {
                slug: body.slug,
                setupFeeStatus: body.setupFeeStatus,
                payoutsEnabled: body.payoutsEnabled,
              },
            },
            {
              id: generateId(),
              workspaceId,
              actorUserId: actor.userId,
              action: "member.invited",
              targetType: "invitation",
              targetId: invitationId,
              ipAddress,
              userAgent,
              metadata: {
                email: body.ownerEmail,
                role: "agency_owner",
              },
            },
          ]);

          return { workspace, ownerInvitation };
        });

        await deps.workspaceCache.invalidate(body.slug);

        const inviteUrl = `${deps.domainConfig.appUrl.replace(/\/+$/, "")}/accept-invite?id=${encodeURIComponent(invitationId)}`;
        await deps.sendEmail({
          type: "workspace_invitation",
          to: body.ownerEmail,
          subject: `You are invited to launch ${body.name}`,
          url: inviteUrl,
          invitationId,
          workspaceId,
          workspaceName: body.name,
          workspaceSlug: body.slug,
          inviterName: actor.name,
          role: "agency_owner",
          recipientName: body.ownerName,
        });

        return reply.status(201).send({
          workspace: created.workspace,
          ownerInvitation: created.ownerInvitation,
        });
      },
    );

    app.get("/api/v1/platform/workspaces", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      requirePlatformAdmin(actor);

      const rows = await deps.db
        .select()
        .from(workspaces)
        .orderBy(desc(workspaces.createdAt));

      const memberCounts = await deps.db
        .select({
          workspaceId: workspaceMembers.workspaceId,
          count: sql<number>`count(*)::int`,
        })
        .from(workspaceMembers)
        .groupBy(workspaceMembers.workspaceId);

      const pendingInviteCounts = await deps.db
        .select({
          workspaceId: invitations.workspaceId,
          count: sql<number>`count(*)::int`,
        })
        .from(invitations)
        .where(eq(invitations.status, "pending"))
        .groupBy(invitations.workspaceId);

      const memberMap = new Map(memberCounts.map((r) => [r.workspaceId, r.count]));
      const inviteMap = new Map(pendingInviteCounts.map((r) => [r.workspaceId, r.count]));

      return {
        workspaces: rows.map((ws) => ({
          ...ws,
          memberCount: memberMap.get(ws.id) ?? 0,
          pendingInvitationCount: inviteMap.get(ws.id) ?? 0,
        })),
      };
    });

    app.patch(
      "/api/v1/platform/workspaces/:workspaceId/status",
      {
        schema: {
          params: z.object({ workspaceId: z.string().min(1) }),
          body: updateWorkspaceStatusSchema,
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        requirePlatformAdmin(actor);

        const { workspaceId } = request.params;
        const { status, reason } = request.body;

        const [existing] = await deps.db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
        }

        const [updated] = await deps.db
          .update(workspaces)
          .set({
            status,
            updatedAt: new Date(),
          })
          .where(eq(workspaces.id, workspaceId))
          .returning();

        await deps.workspaceCache.invalidate(existing.slug);

        await deps.db.insert(auditLogs).values({
          id: generateId(),
          workspaceId,
          actorUserId: actor.userId,
          action: "workspace.status_updated",
          targetType: "workspace",
          targetId: workspaceId,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            previousStatus: existing.status,
            nextStatus: status,
            reason: reason ?? null,
          },
        });

        return { workspace: updated };
      },
    );

    app.patch(
      "/api/v1/platform/workspaces/:workspaceId/settings",
      {
        schema: {
          params: z.object({ workspaceId: z.string().min(1) }),
          body: z
            .object({
              setupFeeStatus: setupFeeStatusSchema.optional(),
              payoutsEnabled: z.boolean().optional(),
            })
            .refine(
              (data) =>
                data.setupFeeStatus !== undefined || data.payoutsEnabled !== undefined,
              { message: "At least one setting field must be provided." },
            ),
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        requirePlatformAdmin(actor);

        const { workspaceId } = request.params;
        const [existing] = await deps.db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
        }

        const [updated] = await deps.db
          .update(workspaces)
          .set({
            ...(request.body.setupFeeStatus !== undefined
              ? { setupFeeStatus: request.body.setupFeeStatus }
              : {}),
            ...(request.body.payoutsEnabled !== undefined
              ? { payoutsEnabled: request.body.payoutsEnabled }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(workspaces.id, workspaceId))
          .returning();

        await deps.db.insert(auditLogs).values({
          id: generateId(),
          workspaceId,
          actorUserId: actor.userId,
          action: "workspace.settings_updated",
          targetType: "workspace",
          targetId: workspaceId,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            setupFeeStatus: updated?.setupFeeStatus,
            payoutsEnabled: updated?.payoutsEnabled,
          },
        });

        return { workspace: updated };
      },
    );
  };
}
