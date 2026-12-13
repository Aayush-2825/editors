import { requirePlatformAdmin, type AppAuth, type SendAuthEmailFn } from "@repo/auth";
import {
  auditLogs,
  DEFAULT_PLAN_CONFIG,
  desc,
  eq,
  generateId,
  invitations,
  sql,
  videoVersions,
  workspaceInvoices,
  workspaceMembers,
  workspaces,
  type Database,
  createRepository,
} from "@repo/db";
import { createGlobalRepo, provisionWorkspace } from "@repo/db/global";
import {
  computeStorageQuotaState,
  createWorkspaceSchema,
  isDerivedPreviewKey,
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
  const repository = createRepository(deps.db);
  const globalRepo = createGlobalRepo(deps.db);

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
        const [existing] = await globalRepo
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

        const workspaceRow = {
          id: workspaceId,
          name: body.name,
          slug: body.slug,
          status: "active" as const,
          planConfig: body.planConfig ?? DEFAULT_PLAN_CONFIG,
          setupFeeStatus: body.setupFeeStatus,
          payoutsEnabled: body.payoutsEnabled,
        };

        const created = await provisionWorkspace(deps.db, workspaceRow, async (tx, workspace) => {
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

      const rows = await globalRepo
        .select()
        .from(workspaces)
        .orderBy(desc(workspaces.createdAt));

      return {
        workspaces: await Promise.all(
          rows.map(async (ws) => {
            const repo = repository.systemScope(ws.id, "platform workspace counts");
            const [[members], [pendingInvites]] = await Promise.all([
              repo.select({ count: sql<number>`count(*)::int` }).from(workspaceMembers),
              repo
                .select({ count: sql<number>`count(*)::int` })
                .from(invitations)
                .where(eq(invitations.status, "pending")),
            ]);
            return {
              ...ws,
              memberCount: members?.count ?? 0,
              pendingInvitationCount: pendingInvites?.count ?? 0,
            };
          }),
        ),
      };
    });

    /**
     * Billing console: one row per agency with storage, quota, amount due and
     * payment status so the platform owner can act without checking each
     * workspace.
     */
    // Not on the scoped repository yet: it reads video_versions, which D17 keeps
    // away from platform routes. Awaiting a decision (see the A2.2c PR).
    app.get("/api/v1/platform/billing", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      requirePlatformAdmin(actor);

      const wsRows = await deps.db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          slug: workspaces.slug,
          status: workspaces.status,
          setupFeeStatus: workspaces.setupFeeStatus,
          planConfig: workspaces.planConfig,
          createdAt: workspaces.createdAt,
        })
        .from(workspaces)
        .orderBy(desc(workspaces.createdAt));

      const versionRows = await deps.db
        .select({
          workspaceId: videoVersions.workspaceId,
          sizeBytes: videoVersions.fileSizeBytes,
          sourceKey: videoVersions.originalObjectKey,
        })
        .from(videoVersions);

      const invoiceRows = await deps.db
        .select({
          workspaceId: workspaceInvoices.workspaceId,
          status: workspaceInvoices.status,
          amountCents: workspaceInvoices.amountCents,
          currency: workspaceInvoices.currency,
        })
        .from(workspaceInvoices);

      const usageByWorkspace = new Map<string, number>();
      for (const version of versionRows) {
        const size = Number(version.sizeBytes ?? 0);
        if (version.sourceKey && isDerivedPreviewKey(version.sourceKey)) continue;
        usageByWorkspace.set(
          version.workspaceId,
          (usageByWorkspace.get(version.workspaceId) ?? 0) + size,
        );
      }

      const invoicesByWorkspace = new Map<
        string,
        { dueCents: number; currency: string; overdue: number; open: number }
      >();
      for (const invoice of invoiceRows) {
        const entry =
          invoicesByWorkspace.get(invoice.workspaceId) ??
          { dueCents: 0, currency: invoice.currency, overdue: 0, open: 0 };
        if (invoice.status === "open" || invoice.status === "overdue") {
          entry.dueCents += Number(invoice.amountCents ?? 0);
          if (invoice.status === "overdue") entry.overdue += 1;
          else entry.open += 1;
        }
        invoicesByWorkspace.set(invoice.workspaceId, entry);
      }

      return {
        workspaces: wsRows.map((ws) => {
          const billedBytes = usageByWorkspace.get(ws.id) ?? 0;
          const quotaState = computeStorageQuotaState({
            billedBytes,
            quotaBytes: ws.planConfig.storageQuotaBytes,
            overageEnabled: ws.planConfig.overageEnabled,
          });
          const invoices = invoicesByWorkspace.get(ws.id) ?? {
            dueCents: 0,
            currency: "USD",
            overdue: 0,
            open: 0,
          };
          return {
            id: ws.id,
            name: ws.name,
            slug: ws.slug,
            status: ws.status,
            setupFeeStatus: ws.setupFeeStatus,
            planName: ws.planConfig.tierName,
            storageQuotaBytes: ws.planConfig.storageQuotaBytes,
            billedBytes,
            quotaState,
            amountDueCents: invoices.dueCents,
            currency: invoices.currency,
            overdueInvoiceCount: invoices.overdue,
            openInvoiceCount: invoices.open,
            createdAt: ws.createdAt,
          };
        }),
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

        const [existing] = await globalRepo
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
        }

        const [updated] = await globalRepo
          .update(workspaces)
          .set({
            status,
            updatedAt: new Date(),
          })
          .where(eq(workspaces.id, workspaceId))
          .returning();

        await deps.workspaceCache.invalidate(existing.slug);

        await repository.systemScope(workspaceId, "platform workspace change").insert(auditLogs).values({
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
        const [existing] = await globalRepo
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
        }

        const [updated] = await globalRepo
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

        await repository.systemScope(workspaceId, "platform workspace change").insert(auditLogs).values({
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
