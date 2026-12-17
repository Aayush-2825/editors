import type { AppAuth } from "@repo/auth";
import { actorUserId, toPerm } from "@repo/authz";
import { verifyBillingWebhook } from "@repo/billing";
import {
  desc,
  eq,
  mergePlanConfig,
  storageUsageSnapshots,
  versions as versionsTable,
  workspaceInvoices,
  workspaceResources,
  workspaces,
  type Database,
  createRepository,
  type ScopedRepository,
} from "@repo/db";
import { findBillingWebhookEvent, recordBillingWebhookEvent } from "@repo/db/lookups";
import {
  BILLING_PROVIDERS,
  billingWebhookSchema,
  computeStorageQuotaState,
  isDerivedPreviewKey,
  planCheckoutSchema,
  purchaseStorageSchema,
  type BillingProviderName,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod, ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import {
  confirmPayment,
  createInvoice,
  failPayment,
  ownerNotifier,
  planPrice,
  storagePrice,
} from "../commands/billing.js";
import { ApiHttpError } from "../lib/errors.js";
import { idempotently } from "../lib/idempotency.js";
import { requireRequestAuthz } from "../middleware/authz.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import type { NotificationService } from "../services/notifications.js";

export interface BillingRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  /** No secret: every delivery is refused (401), in every environment. */
  webhookSecret?: string;
  notificationService?: NotificationService;
}

/** Raw webhook bodies, kept by the webhook route's parser for the signature check. */
const rawBodies = new WeakMap<FastifyRequest, string>();

export function createBillingRoutes(deps: BillingRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  const notifyWorkspaceOwners = ownerNotifier(repository, deps.notificationService);

  /** Who may read billing (§5.6 `view_billing`), and what they may do there. */
  const billingReader = async (request: FastifyRequest) => {
    const authz = await requireRequestAuthz(deps, request);
    const { repo } = authz;
    const ref = { kind: "workspace", id: repo.workspaceId } as const;
    const policy = await authz.authorize(ref, "view_billing");
    return { repo, workspaceId: repo.workspaceId, _perm: toPerm(authz.allowedActions(policy, ref)) };
  };

  const recentInvoices = (repo: ScopedRepository, workspaceId: string) =>
    repo
      .select()
      .from(workspaceInvoices)
      .where(eq(workspaceInvoices.workspaceId, workspaceId))
      .orderBy(desc(workspaceInvoices.createdAt))
      .limit(20);

  return async (app) => {
    app.get("/api/v1/workspace/billing/invoices", async (request) => {
      const { repo, workspaceId, _perm } = await billingReader(request);
      return { invoices: await recentInvoices(repo, workspaceId), _perm };
    });

    app.get("/api/v1/workspace/billing", async (request) => {
      const { repo, workspaceId, _perm } = await billingReader(request);

      const [ws, versions, resources, snapshots, invoices] = await Promise.all([
        repo
          .select({ planConfig: workspaces.planConfig, status: workspaces.status })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1),
        repo
          .select({
            sizeBytes: versionsTable.sizeBytes,
            sourceKey: versionsTable.originalKey,
          })
          .from(versionsTable)
          .where(eq(versionsTable.workspaceId, workspaceId)),
        repo
          .select({ sizeBytes: workspaceResources.sizeBytes })
          .from(workspaceResources)
          .where(eq(workspaceResources.workspaceId, workspaceId)),
        repo
          .select()
          .from(storageUsageSnapshots)
          .where(eq(storageUsageSnapshots.workspaceId, workspaceId))
          .orderBy(desc(storageUsageSnapshots.snapshotDate))
          .limit(30),
        recentInvoices(repo, workspaceId),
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
        await notifyWorkspaceOwners(workspaceId, {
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
        _perm,
      };
    });

    // §5.7: paying is allowed in a read-only workspace. The body names only the
    // provider; anything else the client sends (an amount) is dropped.
    app.post(
      "/api/v1/workspace/billing/invoices",
      { schema: { body: planCheckoutSchema } },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "billing_pay");
        const userId = actorUserId(actor)!;
        return idempotently(repo, request, reply, userId, async (complete) => {
          const { amountCents, currency, tierName } = await planPrice(repo);
          return createInvoice(
            repo,
            {
              amountCents,
              currency,
              provider: request.body.provider,
              domainConfig: deps.domainConfig,
              audit: {
                actorUserId: userId,
                ipAddress: getClientIp(request),
                userAgent: getUserAgent(request),
              },
              metadata: { plan: tierName },
            },
            complete,
          );
        });
      },
    );

    // The amount is the plan's price times the GB; a client amount is dropped.
    // Capacity is only granted by the confirmed payment webhook.
    app.post(
      "/api/v1/workspace/billing/storage",
      { schema: { body: purchaseStorageSchema } },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "billing_purchase_storage");
        const userId = actorUserId(actor)!;
        const { gigabytes, provider } = request.body;
        return idempotently(repo, request, reply, userId, async (complete) => {
          const { amountCents, currency, pricePerGbCents } = await storagePrice(repo, gigabytes);
          return createInvoice(
            repo,
            {
              amountCents,
              currency,
              provider,
              storageGb: gigabytes,
              domainConfig: deps.domainConfig,
              audit: {
                actorUserId: userId,
                ipAddress: getClientIp(request),
                userAgent: getUserAgent(request),
              },
              metadata: { pricePerGbCents },
            },
            complete,
          );
        });
      },
    );

    // The webhook signs its raw bytes, so this route keeps them: its own JSON
    // parser (encapsulated here) records the body text before parsing it.
    await app.register(async (plain) => {
      const webhooks = plain.withTypeProvider<ZodTypeProvider>();
      const defaultJson = webhooks.getDefaultJsonParser("error", "error");
      webhooks.removeContentTypeParser("application/json");
      webhooks.addContentTypeParser("application/json", { parseAs: "string" }, (request, body, done) => {
        const text = String(body);
        rawBodies.set(request, text);
        defaultJson(request, text, done);
      });
      webhooks.post(
        "/api/v1/webhooks/billing/:provider",
        {
          schema: {
            params: z.object({
              provider: z.enum(BILLING_PROVIDERS),
            }),
            body: billingWebhookSchema,
          },
          // Before body validation: an unsigned delivery learns nothing, not even
          // whether its body would have parsed. No secret configured refuses all.
          preValidation: async (request) => {
            const header = (name: string) => {
              const value = request.headers[name];
              return typeof value === "string" ? value : undefined;
            };
            const valid = verifyBillingWebhook({
              secret: deps.webhookSecret,
              rawBody: rawBodies.get(request),
              signature: header("x-billing-signature"),
              timestamp: header("x-billing-timestamp"),
            });
            if (!valid) throw new ApiHttpError(401, "INVALID_SIGNATURE", "Webhook signature invalid.");
          },
        },
        async (request) => {

          const { eventId, eventType, workspaceId, invoiceId, amountCents, currency } = request.body;
          // The delivery log is checked across workspaces; everything else stays
          // inside the workspace the event names.
          const repo = repository.systemScope(workspaceId, "billing webhook");
          if (await findBillingWebhookEvent(deps.db, eventId)) {
            return { ok: true, deduplicated: true };
          }
          const [ws] = await repo
            .select({ id: workspaces.id })
            .from(workspaces)
            .where(eq(workspaces.id, workspaceId))
            .limit(1);
          if (!ws) return { ok: true, deduplicated: false };

          // A rejected or failed delivery is not logged, so the provider can retry
          // it; every change below is safe to repeat.
          let applied = true;
          if (eventType === "invoice.paid") {
            if (!invoiceId || amountCents === undefined || !currency) {
              throw new ApiHttpError(
                400,
                "INVALID_PAYMENT_EVENT",
                "A payment event needs invoiceId, amountCents and currency.",
              );
            }
            const result = await confirmPayment(repo, { eventId, invoiceId, amountCents, currency });
            applied = result.outcome === "paid";
            if (result.outcome === "paid") {
              await notifyWorkspaceOwners(workspaceId, {
                type: "billing",
                title: result.restored
                  ? "Payment confirmed — workspace access restored"
                  : "Payment confirmed",
                body: result.restored
                  ? "The outstanding invoice was paid. Uploads, edits and comments are available again."
                  : "The invoice was paid and recorded on your workspace account.",
                linkUrl: "/billing",
                dedupeKey: `billing-paid:${eventId}`,
              });
              if (result.storageGb) {
                await notifyWorkspaceOwners(workspaceId, {
                  type: "storage_alert",
                  title: "Storage capacity added",
                  body: `${result.storageGb} GB was added to the workspace storage entitlement.`,
                  linkUrl: "/billing",
                  dedupeKey: `billing-storage:${invoiceId}`,
                });
              }
            }
          } else if (eventType === "invoice.payment_failed" && invoiceId) {
            const [invoice] = await repo
              .select({ id: workspaceInvoices.id })
              .from(workspaceInvoices)
              .where(eq(workspaceInvoices.id, invoiceId))
              .limit(1);
            if (!invoice) throw new ApiHttpError(404, "INVOICE_NOT_FOUND", "Invoice not found.");
            applied = await failPayment(repo, eventId, invoiceId);
            if (applied) {
              await notifyWorkspaceOwners(workspaceId, {
                type: "payment_overdue",
                title: "Payment failed",
                body: `The payment for invoice ${invoiceId} did not go through. Update the payment method to keep the workspace writable during the grace period.`,
                linkUrl: "/billing",
                dedupeKey: `billing-failed:${eventId}`,
              });
            }
          } else if (eventType === "subscription.overage_enabled") {
            await mergePlanConfig(repo, { overageEnabled: true });
          } else if (eventType === "subscription.overage_disabled") {
            await mergePlanConfig(repo, { overageEnabled: false });
          }

          await recordBillingWebhookEvent(deps.db, {
            provider: request.params.provider as BillingProviderName,
            eventId,
            workspaceId,
            eventType,
            payload: request.body as unknown as Record<string, unknown>,
          });

          return { ok: true, deduplicated: false, applied };
        },
      );
    });
  };
}
