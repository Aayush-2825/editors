import { requireWorkspaceMember, type AppAuth } from "@repo/auth";
import { getBillingProvider, verifyHmacSha256 } from "@repo/billing";
import {
  and,
  billingWebhookEvents,
  desc,
  eq,
  generateId,
  lt,
  storageUsageSnapshots,
  videoVersions,
  workspaceInvoices,
  workspaceResources,
  workspaces,
  writeAuditLog,
  type Database,
} from "@repo/db";
import {
  BILLING_PROVIDERS,
  billingWebhookSchema,
  canManageBilling,
  computeStorageQuotaState,
  createInvoiceSchema,
  GRACE_PERIOD_DAYS,
  isDerivedPreviewKey,
  type BillingProviderName,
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

export interface BillingRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  webhookSecret?: string;
}

const BILLING_ROLES: readonly WorkspaceRole[] = ["platform_admin", "agency_owner"];

export function createBillingRoutes(deps: BillingRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/workspace/billing", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      requireWorkspaceMember(ctx, BILLING_ROLES);
      if (!canManageBilling(ctx.role, ctx.isPlatformAdmin)) {
        throw new ApiHttpError(
          403,
          "FORBIDDEN",
          "Only agency owners can view and manage billing.",
        );
      }

      const [ws, versions, resources, snapshots, invoices] = await Promise.all([
        deps.db
          .select({ planConfig: workspaces.planConfig, status: workspaces.status })
          .from(workspaces)
          .where(eq(workspaces.id, ctx.workspaceId))
          .limit(1),
        deps.db
          .select({
            sizeBytes: videoVersions.fileSizeBytes,
            sourceKey: videoVersions.originalObjectKey,
          })
          .from(videoVersions)
          .where(eq(videoVersions.workspaceId, ctx.workspaceId)),
        deps.db
          .select({ sizeBytes: workspaceResources.sizeBytes })
          .from(workspaceResources)
          .where(eq(workspaceResources.workspaceId, ctx.workspaceId)),
        deps.db
          .select()
          .from(storageUsageSnapshots)
          .where(eq(storageUsageSnapshots.workspaceId, ctx.workspaceId))
          .orderBy(desc(storageUsageSnapshots.snapshotDate))
          .limit(30),
        deps.db
          .select()
          .from(workspaceInvoices)
          .where(eq(workspaceInvoices.workspaceId, ctx.workspaceId))
          .orderBy(desc(workspaceInvoices.createdAt))
          .limit(20),
      ]);

      let billedBytes = 0;
      let previewBytes = 0;
      for (const v of versions) {
        const sz = Number(v.sizeBytes ?? 0);
        if (v.sourceKey && isDerivedPreviewKey(v.sourceKey)) {
          previewBytes += sz;
        } else {
          billedBytes += sz;
        }
      }
      for (const r of resources) {
        billedBytes += Number(r.sizeBytes ?? 0);
      }

      const planConfig = ws[0]?.planConfig ?? {
        tierName: "standard",
        storageQuotaBytes: 500_000_000_000,
        burstPercent: 10,
        overageEnabled: false,
      };
      const quotaState = computeStorageQuotaState({
        billedBytes,
        quotaBytes: planConfig.storageQuotaBytes,
        overageEnabled: planConfig.overageEnabled,
      });

      return {
        planConfig,
        workspaceStatus: ws[0]?.status ?? "active",
        billedBytes,
        previewBytes,
        quotaState,
        snapshots,
        invoices,
      };
    });

    app.post(
      "/api/v1/workspace/billing/invoices",
      {
        schema: {
          body: createInvoiceSchema,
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
        requireWorkspaceMember(ctx, BILLING_ROLES);
        if (!canManageBilling(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Billing access denied.");
        }

        const [ws] = await deps.db
          .select({ name: workspaces.name })
          .from(workspaces)
          .where(eq(workspaces.id, ctx.workspaceId))
          .limit(1);

        const provider = getBillingProvider(request.body.provider);
        const session = await provider.createCheckoutSession({
          workspaceId: ctx.workspaceId,
          workspaceName: ws?.name ?? ctx.workspaceSlug,
          amountCents: request.body.amountCents,
          currency: request.body.currency,
          successUrl: `${deps.domainConfig.appUrl}/billing`,
          cancelUrl: `${deps.domainConfig.appUrl}/billing`,
        });

        const [created] = await deps.db
          .insert(workspaceInvoices)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            provider: request.body.provider,
            externalId: session.externalId,
            amountCents: request.body.amountCents,
            currency: request.body.currency,
            status: "open",
            dueAt: request.body.dueAt
              ? new Date(request.body.dueAt)
              : new Date(Date.now() + 7 * 86_400_000),
          })
          .returning();

        return reply.status(201).send({ invoice: created, checkoutUrl: session.checkoutUrl });
      },
    );

    app.post("/api/v1/workspace/billing/run-grace-check", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      requireWorkspaceMember(ctx, BILLING_ROLES);
      if (!canManageBilling(ctx.role, ctx.isPlatformAdmin)) {
        throw new ApiHttpError(403, "FORBIDDEN", "Billing access denied.");
      }

      const cutoff = new Date(Date.now() - GRACE_PERIOD_DAYS * 86_400_000);
      const overdue = await deps.db
        .select({ id: workspaceInvoices.id })
        .from(workspaceInvoices)
        .where(
          and(
            eq(workspaceInvoices.workspaceId, ctx.workspaceId),
            eq(workspaceInvoices.status, "open"),
            lt(workspaceInvoices.dueAt, cutoff),
          ),
        );

      if (overdue.length > 0) {
        for (const inv of overdue) {
          await deps.db
            .update(workspaceInvoices)
            .set({ status: "overdue" })
            .where(eq(workspaceInvoices.id, inv.id));
        }
        await deps.db
          .update(workspaces)
          .set({ status: "read_only", updatedAt: new Date() })
          .where(eq(workspaces.id, ctx.workspaceId));

        await writeAuditLog(deps.db, {
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "workspace.grace_read_only",
          targetType: "workspace",
          targetId: ctx.workspaceId,
          metadata: { overdueCount: overdue.length },
        });
      }

      return { transitionedToReadOnly: overdue.length > 0, overdueCount: overdue.length };
    });

    app.post(
      "/api/v1/webhooks/billing/:provider",
      {
        schema: {
          params: z.object({
            provider: z.enum(BILLING_PROVIDERS),
          }),
          body: billingWebhookSchema,
        },
      },
      async (request) => {
        const secret = deps.webhookSecret ?? process.env.BILLING_WEBHOOK_SECRET;
        if (secret) {
          const sig = String(request.headers["x-billing-signature"] ?? "");
          if (!verifyHmacSha256(JSON.stringify(request.body), sig, secret)) {
            throw new ApiHttpError(401, "INVALID_SIGNATURE", "Webhook signature invalid.");
          }
        }

        const { eventId, eventType, workspaceId, invoiceId } = request.body;
        const [existingEvent] = await deps.db
          .select({ id: billingWebhookEvents.id })
          .from(billingWebhookEvents)
          .where(eq(billingWebhookEvents.eventId, eventId))
          .limit(1);

        if (existingEvent) {
          return { ok: true, deduplicated: true };
        }

        await deps.db.insert(billingWebhookEvents).values({
          id: generateId(),
          provider: request.params.provider as BillingProviderName,
          eventId,
          workspaceId,
          eventType,
          payload: request.body as unknown as Record<string, unknown>,
        });

        const [ws] = await deps.db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);
        if (!ws) {
          return { ok: true, deduplicated: false };
        }

        if (eventType === "invoice.paid") {
          if (invoiceId) {
            await deps.db
              .update(workspaceInvoices)
              .set({ status: "paid", paidAt: new Date() })
              .where(eq(workspaceInvoices.id, invoiceId));
          }
          if (ws.status === "read_only") {
            await deps.db
              .update(workspaces)
              .set({ status: "active", updatedAt: new Date() })
              .where(eq(workspaces.id, workspaceId));
          }
        } else if (eventType === "invoice.payment_failed" && invoiceId) {
          await deps.db
            .update(workspaceInvoices)
            .set({ status: "overdue" })
            .where(eq(workspaceInvoices.id, invoiceId));
        } else if (eventType === "subscription.overage_enabled") {
          await deps.db
            .update(workspaces)
            .set({
              planConfig: { ...ws.planConfig, overageEnabled: true },
              updatedAt: new Date(),
            })
            .where(eq(workspaces.id, workspaceId));
        } else if (eventType === "subscription.overage_disabled") {
          await deps.db
            .update(workspaces)
            .set({
              planConfig: { ...ws.planConfig, overageEnabled: false },
              updatedAt: new Date(),
            })
            .where(eq(workspaces.id, workspaceId));
        }

        return { ok: true, deduplicated: false };
      },
    );
  };
}
