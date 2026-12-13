import { requireWorkspaceMember, type AppAuth } from "@repo/auth";
import { getBillingProvider, verifyHmacSha256 } from "@repo/billing";
import { overdueLockPath } from "@repo/domain";
import {
  and,
  desc,
  eq,
  generateId,
  lt,
  storageUsageSnapshots,
  versions as versionsTable,
  workspaceInvoices,
  workspaceMembers,
  workspaceResources,
  workspaces,
  writeAuditLog,
  type Database,
  createRepository,
} from "@repo/db";
import { findBillingWebhookEvent, recordBillingWebhookEvent } from "@repo/db/lookups";
import {
  BILLING_PROVIDERS,
  billingWebhookSchema,
  canManageBilling,
  computeStorageQuotaState,
  createInvoiceSchema,
  GRACE_PERIOD_DAYS,
  isDerivedPreviewKey,
  purchaseStorageSchema,
  type BillingProviderName,
  type WorkspaceRole,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { workspaces as workspaceCommands } from "../commands/index.js";
import { ApiHttpError } from "../lib/errors.js";
import {
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";
import type { NotificationService } from "../services/notifications.js";

export interface BillingRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  webhookSecret?: string;
  notificationService?: NotificationService;
}

const BILLING_ROLES: readonly WorkspaceRole[] = ["platform_admin", "agency_owner"];

export function createBillingRoutes(deps: BillingRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  const notifyWorkspaceOwners = async (
    workspaceId: string,
    input: {
      type: "payment_overdue" | "billing" | "storage_alert";
      title: string;
      body: string;
      linkUrl?: string;
      dedupeKey?: string;
    },
  ) => {
    if (!deps.notificationService) return;
    const owners = await repository
      .systemScope(workspaceId, "notify workspace owners")
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.role, "agency_owner"),
        ),
      );
    for (const owner of owners) {
      await deps.notificationService.notify({
        workspaceId,
        userId: owner.userId,
        type: input.type,
        title: input.title,
        body: input.body,
        linkUrl: input.linkUrl,
        dedupeKey: input.dedupeKey,
      });
    }
  };

  return async (app) => {
    app.get("/api/v1/workspace/billing", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, BILLING_ROLES);
      if (!canManageBilling(ctx.role, ctx.isPlatformAdmin)) {
        throw new ApiHttpError(
          403,
          "FORBIDDEN",
          "Only agency owners can view and manage billing.",
        );
      }

      const [ws, versions, resources, snapshots, invoices] = await Promise.all([
        repo
          .select({ planConfig: workspaces.planConfig, status: workspaces.status })
          .from(workspaces)
          .where(eq(workspaces.id, ctx.workspaceId))
          .limit(1),
        repo
          .select({
            sizeBytes: versionsTable.sizeBytes,
            sourceKey: versionsTable.originalKey,
          })
          .from(versionsTable)
          .where(eq(versionsTable.workspaceId, ctx.workspaceId)),
        repo
          .select({ sizeBytes: workspaceResources.sizeBytes })
          .from(workspaceResources)
          .where(eq(workspaceResources.workspaceId, ctx.workspaceId)),
        repo
          .select()
          .from(storageUsageSnapshots)
          .where(eq(storageUsageSnapshots.workspaceId, ctx.workspaceId))
          .orderBy(desc(storageUsageSnapshots.snapshotDate))
          .limit(30),
        repo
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

      // Storage threshold alerts (80% / 100% / 110%) reach the owner once per
      // threshold per day so a busy workspace does not repeat the same alert.
      const usagePercent =
        planConfig.storageQuotaBytes > 0
          ? (billedBytes / planConfig.storageQuotaBytes) * 100
          : 0;
      const thresholds: Array<{ percent: number; title: string; body: string }> =
        [
          {
            percent: 110,
            title: "Storage limit reached",
            body: "Uploads are blocked until storage capacity is added or paid overage is enabled.",
          },
          {
            percent: 100,
            title: "Storage limit reached",
            body: "The workspace is at its storage limit. Add capacity to keep uploading.",
          },
          {
            percent: 80,
            title: "Storage usage is high",
            body: "The workspace has used 80% of its included storage.",
          },
        ];
      const dayStamp = new Date().toISOString().slice(0, 10);
      for (const threshold of thresholds) {
        if (usagePercent < threshold.percent) continue;
        await notifyWorkspaceOwners(ctx.workspaceId, {
          type: "storage_alert",
          title: threshold.title,
          body: threshold.body,
          linkUrl: "/billing",
          dedupeKey: `storage-threshold:${threshold.percent}:${dayStamp}`,
        });
      }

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
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx, BILLING_ROLES);
        if (!canManageBilling(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Billing access denied.");
        }

        const [ws] = await repo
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

        const [created] = await repo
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

    app.post(
      "/api/v1/workspace/billing/storage",
      {
        schema: {
          body: purchaseStorageSchema,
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
        requireWorkspaceMember(ctx, BILLING_ROLES);
        if (!canManageBilling(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Billing access denied.");
        }

        const [ws] = await repo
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

        // Capacity is only granted by the confirmed payment webhook.
        const [created] = await repo
          .insert(workspaceInvoices)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            provider: request.body.provider,
            externalId: session.externalId,
            amountCents: request.body.amountCents,
            currency: request.body.currency,
            status: "open",
            dueAt: new Date(Date.now() + 7 * 86_400_000),
          })
          .returning();

        await writeAuditLog(repo, {
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "billing.storage_purchase_requested",
          targetType: "workspace",
          targetId: ctx.workspaceId,
          metadata: {
            gigabytes: request.body.gigabytes,
            amountCents: request.body.amountCents,
            invoiceId: created?.id ?? null,
          },
        });

        return reply.status(201).send({
          invoice: created,
          checkoutUrl: session.checkoutUrl,
          gigabytes: request.body.gigabytes,
        });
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
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, BILLING_ROLES);
      if (!canManageBilling(ctx.role, ctx.isPlatformAdmin)) {
        throw new ApiHttpError(403, "FORBIDDEN", "Billing access denied.");
      }

      const cutoff = new Date(Date.now() - GRACE_PERIOD_DAYS * 86_400_000);
      const overdue = await repo
        .select({ id: workspaceInvoices.id, dueAt: workspaceInvoices.dueAt })
        .from(workspaceInvoices)
        .where(
          and(
            eq(workspaceInvoices.workspaceId, ctx.workspaceId),
            eq(workspaceInvoices.status, "open"),
            lt(workspaceInvoices.dueAt, cutoff),
          ),
        );

      // Remind the owner while the grace period is still running.
      const openInvoices = await repo
        .select({
          id: workspaceInvoices.id,
          dueAt: workspaceInvoices.dueAt,
          amountCents: workspaceInvoices.amountCents,
        })
        .from(workspaceInvoices)
        .where(
          and(
            eq(workspaceInvoices.workspaceId, ctx.workspaceId),
            eq(workspaceInvoices.status, "open"),
          ),
        );

      for (const invoice of openInvoices) {
        const daysRemaining = Math.max(
          0,
          Math.ceil((invoice.dueAt.getTime() - Date.now()) / 86_400_000),
        );
        await notifyWorkspaceOwners(ctx.workspaceId, {
          type: "payment_overdue",
          title: daysRemaining > 0
            ? `Invoice due in ${daysRemaining} day${daysRemaining === 1 ? "" : "s"}`
            : "Payment overdue — grace period running",
          body:
            daysRemaining > 0
              ? `Payment for invoice ${invoice.id} is due in ${daysRemaining} day${daysRemaining === 1 ? "" : "s"}. The workspace stays writable until the grace period ends.`
              : `Payment for invoice ${invoice.id} is overdue. After ${GRACE_PERIOD_DAYS} days the workspace becomes read-only until the payment is confirmed.`,
          linkUrl: "/billing",
          dedupeKey: `billing-reminder:${invoice.id}:${daysRemaining}`,
        });
      }

      if (overdue.length > 0) {
        for (const inv of overdue) {
          await repo
            .update(workspaceInvoices)
            .set({ status: "overdue" })
            .where(eq(workspaceInvoices.id, inv.id));
        }
        // Stepped lock (§4.4): active → past_due → read_only, each step a
        // versioned, audited system move in one transaction.
        await workspaceCommands.runSystemBillingCommands(
          repo,
          (row) => overdueLockPath(row.status),
          {
            actorUserId: actor.userId,
            action: "workspace.grace_read_only",
            metadata: { overdueCount: overdue.length },
          },
        );

        await notifyWorkspaceOwners(ctx.workspaceId, {
          type: "payment_overdue",
          title: "Workspace is now read-only",
          body: `The grace period of ${GRACE_PERIOD_DAYS} days ended with ${overdue.length} unpaid invoice${overdue.length === 1 ? "" : "s"}. Uploads, edits and comments are paused until the payment is confirmed. Existing files and playback stay available.`,
          linkUrl: "/billing",
          dedupeKey: `billing-read-only:${overdue.map((i) => i.id).join("-")}`,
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
        // The delivery log is checked across workspaces; everything else stays
        // inside the workspace the event names.
        const repo = repository.systemScope(workspaceId, "billing webhook");
        const existingEvent = await findBillingWebhookEvent(deps.db, eventId);

        if (existingEvent) {
          return { ok: true, deduplicated: true };
        }

        // Checked before the event is recorded, so a rejected delivery can be retried.
        if ((eventType === "invoice.paid" || eventType === "invoice.payment_failed") && invoiceId) {
          const [invoice] = await repo
            .select({ id: workspaceInvoices.id })
            .from(workspaceInvoices)
            .where(eq(workspaceInvoices.id, invoiceId))
            .limit(1);
          if (!invoice) {
            throw new ApiHttpError(404, "INVOICE_NOT_FOUND", "Invoice not found.");
          }
        }

        await recordBillingWebhookEvent(deps.db, {
          provider: request.params.provider as BillingProviderName,
          eventId,
          workspaceId,
          eventType,
          payload: request.body as unknown as Record<string, unknown>,
        });

        const [ws] = await repo
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);
        if (!ws) {
          return { ok: true, deduplicated: false };
        }

        if (eventType === "invoice.paid") {
          if (invoiceId) {
            await repo
              .update(workspaceInvoices)
              .set({ status: "paid", paidAt: new Date() })
              .where(eq(workspaceInvoices.id, invoiceId));
          }
          const { before } = await workspaceCommands.runSystemBillingCommands(
            repo,
            (row) => (row.status === "past_due" || row.status === "read_only" ? ["record_payment"] : []),
            { actorUserId: null, action: "workspace.payment_recorded", metadata: { eventId } },
          );
          const restored = before.status === "read_only";
          await notifyWorkspaceOwners(workspaceId, {
            type: "billing",
            title: restored
              ? "Payment confirmed — workspace access restored"
              : "Payment confirmed",
            body: restored
              ? "The outstanding invoice was paid. Uploads, edits and comments are available again."
              : "The invoice was paid and recorded on your workspace account.",
            linkUrl: "/billing",
            dedupeKey: `billing-paid:${eventId}`,
          });
        } else if (eventType === "invoice.payment_failed" && invoiceId) {
          await repo
            .update(workspaceInvoices)
            .set({ status: "overdue" })
            .where(eq(workspaceInvoices.id, invoiceId));
          // Stays writable while past due; the grace check locks it later.
          await workspaceCommands.runSystemBillingCommands(
            repo,
            (row) => (row.status === "active" ? ["mark_past_due"] : []),
            { actorUserId: null, action: "workspace.past_due", metadata: { eventId, invoiceId } },
          );
          await notifyWorkspaceOwners(workspaceId, {
            type: "payment_overdue",
            title: "Payment failed",
            body: `The payment for invoice ${invoiceId} did not go through. Update the payment method to keep the workspace writable during the grace period.`,
            linkUrl: "/billing",
            dedupeKey: `billing-failed:${eventId}`,
          });
        } else if (eventType === "subscription.overage_enabled") {
          await repo
            .update(workspaces)
            .set({
              planConfig: { ...ws.planConfig, overageEnabled: true },
              updatedAt: new Date(),
            })
            .where(eq(workspaces.id, workspaceId));
        } else if (eventType === "subscription.overage_disabled") {
          await repo
            .update(workspaces)
            .set({
              planConfig: { ...ws.planConfig, overageEnabled: false },
              updatedAt: new Date(),
            })
            .where(eq(workspaces.id, workspaceId));
        } else if (eventType === "subscription.storage_purchased") {
          const extraBytes =
            (request.body.gigabytes ?? 0) * 1_000_000_000;
          if (extraBytes > 0) {
            await repo
              .update(workspaces)
              .set({
                planConfig: {
                  ...ws.planConfig,
                  storageQuotaBytes: ws.planConfig.storageQuotaBytes + extraBytes,
                },
                updatedAt: new Date(),
              })
              .where(eq(workspaces.id, workspaceId));
            await notifyWorkspaceOwners(workspaceId, {
              type: "storage_alert",
              title: "Storage capacity added",
              body: `${request.body.gigabytes} GB was added to the workspace storage entitlement.`,
              linkUrl: "/billing",
              dedupeKey: `billing-storage:${eventId}`,
            });
          }
        }

        return { ok: true, deduplicated: false };
      },
    );
  };
}
