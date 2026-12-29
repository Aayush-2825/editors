import {
  PLATFORM_CONSOLE_CLASSES,
  requirePlatformAdmin,
  type AppAuth,
  type SendAuthEmailFn,
} from "@repo/auth";
import { userActor } from "@repo/domain";
import {
  and,
  auditLogs,
  DEFAULT_PLAN_CONFIG,
  eq,
  ilike,
  keyset,
  mergePlanConfig,
  generateId,
  invitations,
  or,
  workspaces,
  type Database,
  createRepository,
} from "@repo/db";
import { createGlobalRepo, provisionWorkspace } from "@repo/db/global";
import { countPeopleByWorkspace, sumBilledStorageByWorkspace, sumUnpaidInvoicesByWorkspace } from "@repo/db/lookups";
import {
  computeStorageQuotaState,
  createWorkspaceSchema,
  platformWorkspacesQuerySchema,
  setupFeeStatusSchema,
  updateWorkspaceStatusSchema,
  workspacePlanConfigSchema,
  billingCurrencySchema,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { CONSOLE_ACTOR } from "../lib/audit-view.js";
import type { DomainConfig } from "../lib/domain.js";
import { workspaces as workspaceCommands } from "../commands/index.js";
import { toWorkspaceWire } from "../lib/media-wire.js";
import { INVITE_TTL_MS } from "../commands/invitations.js";
import { ApiHttpError } from "../lib/errors.js";
import { containing } from "../lib/search.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
} from "../middleware/auth-tenant.js";
import type { WorkspaceSlugCache } from "../services/workspace-cache.js";
import { ownerInvitationMail } from "./platform-billing.js";

export interface PlatformRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  workspaceCache: WorkspaceSlugCache;
  sendEmail: SendAuthEmailFn;
}

export function createPlatformRoutes(deps: PlatformRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);
  const globalRepo = createGlobalRepo(deps.db);

  /** One page of all workspaces, newest first. */
  async function workspacePage(list: string, { search, status, ...page }: z.infer<typeof platformWorkspacesQuerySchema>) {
    const keys = keyset({ list, filters: { search, status }, sortBy: workspaces.createdAt, id: workspaces.id, direction: "desc", ...page });
    const rows = await globalRepo
      .select({ workspace: workspaces, cursorKey: keys.key })
      .from(workspaces)
      .where(
        and(
          status && eq(workspaces.status, status),
          search === undefined ? undefined : or(ilike(workspaces.name, containing(search)), ilike(workspaces.slug, containing(search))),
          keys.after,
        ),
      )
      .orderBy(...keys.orderBy)
      .limit(keys.fetch);
    const { items, nextCursor } = keys.page(rows, (row) => row.workspace.id);
    return { rows: items.map((row) => row.workspace), nextCursor };
  }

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
                actor: CONSOLE_ACTOR,
              },
            },
          ]);

          return { workspace, ownerInvitation };
        });

        await deps.workspaceCache.invalidate(body.slug);

        await deps.sendEmail({
          ...ownerInvitationMail(deps.domainConfig, created.workspace, { id: invitationId, email: body.ownerEmail }, actor.name),
          recipientName: body.ownerName,
        });

        return reply.status(201).send({
          workspace: created.workspace,
          ownerInvitation: created.ownerInvitation,
        });
      },
    );

    app.get("/api/v1/platform/workspaces", { schema: { querystring: platformWorkspacesQuerySchema } }, async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      requirePlatformAdmin(actor);

      const { rows, nextCursor } = await workspacePage("platform-workspaces", request.query);
      const { members, pendingInvitations } = await countPeopleByWorkspace(deps.db, rows.map((ws) => ws.id));
      return {
        workspaces: rows.map((ws) => ({
          ...toWorkspaceWire(ws),
          memberCount: members.get(ws.id) ?? 0,
          pendingInvitationCount: pendingInvitations.get(ws.id) ?? 0,
        })),
        nextCursor,
      };
    });

    /**
     * Billing console: one row per agency with storage, quota, amount due and
     * payment status so the platform owner can act without checking each
     * workspace.
     */
    app.get("/api/v1/platform/billing", { schema: { querystring: platformWorkspacesQuerySchema } }, async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      requirePlatformAdmin(actor);

      const { rows, nextCursor } = await workspacePage("platform-billing", request.query);
      const pageIds = rows.map((ws) => ws.id);
      // Totals only: platform routes never read the video rows (D17).
      const [usage, unpaid] = await Promise.all([
        sumBilledStorageByWorkspace(deps.db, pageIds),
        sumUnpaidInvoicesByWorkspace(deps.db, pageIds),
      ]);
      const billed = new Map(usage.map((row) => [row.workspaceId, row.billedBytes]));

      return {
        workspaces: rows.map((ws) => {
          const billedBytes = billed.get(ws.id) ?? 0;
          // Amounts of two currencies are never added; the first is the one owed longest.
          const due = unpaid.filter((row) => row.workspaceId === ws.id);
          return {
            id: ws.id,
            name: ws.name,
            slug: ws.slug,
            status: ws.status,
            rowVersion: ws.rowVersion,
            setupFeeStatus: ws.setupFeeStatus,
            planName: ws.planConfig.tierName,
            storageQuotaBytes: ws.planConfig.storageQuotaBytes,
            billedBytes,
            quotaState: computeStorageQuotaState({ ...ws.planConfig, billedBytes }),
            amountDueCents: due[0]?.amountCents ?? 0,
            currency: due[0]?.currency ?? ws.planConfig.currency ?? "USD",
            amountsDue: due.map(({ currency, amountCents }) => ({ currency, amountCents })),
            oldestDueAt: due[0]?.oldestDueAt ?? null,
            overdueInvoiceCount: due.reduce((total, row) => total + row.overdue, 0),
            openInvoiceCount: due.reduce((total, row) => total + row.open, 0),
            createdAt: ws.createdAt,
          };
        }),
        nextCursor,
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
        const { status, reason, expectedRowVersion } = request.body;

        const [existing] = await globalRepo
          .select({ slug: workspaces.slug })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
        }

        // §4.4, F11: one legal billing move per request; a direct lock is
        // `admin_lock` (reason required). Versioned and audited in one transaction.
        const updated = await workspaceCommands.setBillingStatus(
          repository.systemScope(workspaceId, "platform workspace status change"),
          {
            to: status,
            expectedRowVersion,
            reason,
            actor: userActor(actor.userId, PLATFORM_CONSOLE_CLASSES),
            audit: {
              actorUserId: actor.userId,
              ipAddress: getClientIp(request),
              userAgent: getUserAgent(request),
            },
          },
        );

        await deps.workspaceCache.invalidate(existing.slug);

        return { workspace: toWorkspaceWire(updated!) };
      },
    );

    app.patch(
      "/api/v1/platform/workspaces/:workspaceId/settings",
      {
        schema: {
          params: z.object({ workspaceId: z.string().min(1) }),
          body: z
            .object({
              payoutsEnabled: z.boolean().optional(),
              priceCents: workspacePlanConfigSchema.shape.priceCents,
              // Invoices can be written in these only.
              currency: billingCurrencySchema.optional(),
              storagePricePerGbCents: workspacePlanConfigSchema.shape.storagePricePerGbCents,
              overagePricePerGbCents: workspacePlanConfigSchema.shape.overagePricePerGbCents,
              setupFeeCents: workspacePlanConfigSchema.shape.setupFeeCents,
              overageEnabled: z.boolean().optional(),
            })
            .refine(
              (data) =>
                data.payoutsEnabled !== undefined ||
                data.priceCents !== undefined ||
                data.storagePricePerGbCents !== undefined ||
                data.overagePricePerGbCents !== undefined ||
                data.setupFeeCents !== undefined ||
                data.overageEnabled !== undefined,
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

        const { priceCents, currency, storagePricePerGbCents, overagePricePerGbCents, setupFeeCents, overageEnabled } = request.body;
        // What a later invoice is worked out from.
        const prices = {
          ...(priceCents !== undefined ? { priceCents } : {}),
          ...(priceCents !== undefined || currency !== undefined ? { currency: currency ?? existing.planConfig.currency ?? "USD" } : {}),
          ...(storagePricePerGbCents !== undefined ? { storagePricePerGbCents } : {}),
          ...(overagePricePerGbCents !== undefined ? { overagePricePerGbCents } : {}),
          ...(setupFeeCents !== undefined ? { setupFeeCents } : {}),
          ...(overageEnabled !== undefined ? { overageEnabled } : {}),
        };
        const updated = await repository
          .systemScope(workspaceId, "platform workspace settings")
          .transaction(async (tx) => {
            const [current] = await tx
              .select({ rowVersion: workspaces.rowVersion })
              .from(workspaces)
              .where(eq(workspaces.id, workspaceId))
              .for("no key update");
            if (Object.keys(prices).length > 0) {
              await mergePlanConfig(tx, prices);
              await tx.insert(auditLogs).values({
                id: generateId(),
                workspaceId,
                actorUserId: actor.userId,
                action: "billing.prices_changed",
                targetType: "workspace",
                targetId: workspaceId,
                ipAddress: getClientIp(request),
                userAgent: getUserAgent(request),
                metadata: { ...prices, actor: CONSOLE_ACTOR },
              });
            }
            // Versioned, so that whoever saw the old settings is told (`recordSetupFee`, a status change).
            const row = await tx.updateVersioned(workspaces, {
              id: workspaceId,
              expectedRowVersion: current!.rowVersion,
              set: {
                ...(request.body.payoutsEnabled !== undefined
                  ? { payoutsEnabled: request.body.payoutsEnabled }
                  : {}),
                updatedAt: new Date(),
              },
            });
            await tx.insert(auditLogs).values({
              id: generateId(),
              workspaceId,
              actorUserId: actor.userId,
              action: "workspace.settings_updated",
              targetType: "workspace",
              targetId: workspaceId,
              ipAddress: getClientIp(request),
              userAgent: getUserAgent(request),
              metadata: {
                payoutsEnabled: row?.payoutsEnabled,
                priceCents: row?.planConfig.priceCents,
                currency: row?.planConfig.currency,
                storagePricePerGbCents: row?.planConfig.storagePricePerGbCents,
              },
            });

            return row;
          });

        return { workspace: toWorkspaceWire(updated!) };
      },
    );
  };
}
