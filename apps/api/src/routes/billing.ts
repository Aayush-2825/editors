import type { AppAuth } from "@repo/auth";
import { actorUserId, toPerm } from "@repo/authz";
import { insertInvoice, isBillingCurrency, taxRateOf } from "@repo/commands";
import { verifyBillingWebhook, type OnlineProvider, type PaymentProviders } from "@repo/billing";
import {
  and,
  auditLogs,
  billingPaymentAttempts,
  billingReceipts,
  billingWebhookEvents,
  desc,
  eq,
  generateId,
  gt,
  inArray,
  keyset,
  mergePlanConfig,
  not,
  storageUsageSnapshots,
  workspaceBillingProfiles,
  workspaceInvoiceLines,
  workspaceInvoices,
  workspaces,
  type Database,
  createRepository,
  type ScopedRepository,
} from "@repo/db";
import {
  BILLING_PROVIDERS,
  billingDetailsSchema,
  billingWebhookSchema,
  computeStorageQuotaState,
  CURRENCY_PROVIDER,
  invoiceCheckoutSchema,
  pageQuerySchema,
  planCheckoutSchema,
  purchaseStorageSchema,
  type BillingProviderName,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod, ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import {
  billingPageOf,
  confirmPayment,
  failPayment,
  INVOICE_COLUMNS,
  invoiceRow,
  lockWorkspace,
  orderStorage,
  planPrice,
  auditNewInvoice,
} from "../commands/billing.js";
import { awaitingMessage, pay, unpaidPlanInvoice } from "../commands/checkout.js";
import { applyProviderMessage } from "../commands/provider-messages.js";
import { ApiHttpError } from "../lib/errors.js";
import { idempotently } from "../lib/idempotency.js";
import { requireRequestAuthz } from "../middleware/authz.js";
import { rateLimited } from "../plugins/auth-rate-limit.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";

export interface BillingRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  /** Signs our own test envelope. Without it, and always in production, that envelope is refused. */
  webhookSecret?: string;
  /** Those with all of their secrets; a provider that is not here is not offered. */
  providers: PaymentProviders;
}

/** Raw webhook bodies, kept by the webhook route's parser for the signature check. */
const rawBodies = new WeakMap<FastifyRequest, Buffer>();

type Profile = typeof workspaceBillingProfiles.$inferSelect;

/** What the owner filled in; version 0 while there is nothing. */
const detailsOf = (profile: Profile | undefined) => ({
  legalName: profile?.legalName ?? "",
  address: profile?.address ?? "",
  country: profile?.country ?? "",
  taxNumber: profile?.taxNumber ?? "",
  rowVersion: profile?.rowVersion ?? 0,
});

const planConfig_currency = (plan: { currency?: string } | undefined) => {
  const currency = plan?.currency ?? "USD";
  return isBillingCurrency(currency) ? currency : null;
};

/** Which of these invoices are waiting for their message, asked once for all of them. */
async function confirmingAmong(repo: ScopedRepository, invoiceIds: string[]): Promise<Set<string>> {
  if (invoiceIds.length === 0) return new Set();
  const rows = await repo
    .select({ invoiceId: billingPaymentAttempts.invoiceId })
    .from(billingPaymentAttempts)
    .where(and(inArray(billingPaymentAttempts.invoiceId, invoiceIds), awaitingMessage));
  return new Set(rows.map((row) => row.invoiceId));
}

export function createBillingRoutes(deps: BillingRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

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
      .select(INVOICE_COLUMNS)
      .from(workspaceInvoices)
      .where(eq(workspaceInvoices.workspaceId, workspaceId))
      .orderBy(desc(workspaceInvoices.createdAt))
      .limit(20);

  return async (app) => {
    app.get("/api/v1/workspace/billing/invoices", { schema: { querystring: pageQuerySchema } }, async (request) => {
      const { repo, workspaceId, _perm } = await billingReader(request);
      const keys = keyset({
        list: "invoices",
        sortBy: workspaceInvoices.createdAt,
        id: workspaceInvoices.id,
        direction: "desc",
        ...request.query,
      });
      const rows = await repo
        .select({ invoice: INVOICE_COLUMNS, cursorKey: keys.key })
        .from(workspaceInvoices)
        .where(and(eq(workspaceInvoices.workspaceId, workspaceId), keys.after))
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.invoice.id);
      const confirming = await confirmingAmong(repo, items.map((row) => row.invoice.id));
      return {
        invoices: items.map((row) => ({
          ...row.invoice,
          isConfirming: confirming.has(row.invoice.id) && row.invoice.status !== "paid",
        })),
        nextCursor,
        _perm,
      };
    });

    app.get("/api/v1/workspace/billing/invoices/:invoiceId", { schema: { params: z.object({ invoiceId: z.string().min(1) }) } }, async (request) => {
      const { repo, _perm } = await billingReader(request);
      const invoice = await invoiceRow(repo, request.params.invoiceId);
      const [lines, [attempt], [receipt], confirming] = await Promise.all([
        repo
          .select({ kind: workspaceInvoiceLines.kind, description: workspaceInvoiceLines.description, quantity: workspaceInvoiceLines.quantity, amountCents: workspaceInvoiceLines.amountCents })
          .from(workspaceInvoiceLines)
          .where(eq(workspaceInvoiceLines.invoiceId, invoice.id))
          .orderBy(workspaceInvoiceLines.position),
        repo.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.invoiceId, invoice.id)).orderBy(desc(billingPaymentAttempts.createdAt)).limit(1),
        repo.select({ number: billingReceipts.number }).from(billingReceipts).where(eq(billingReceipts.invoiceId, invoice.id)).limit(1),
        confirmingAmong(repo, [invoice.id]),
      ]);
      // In words only: no provider's text, id or address of a payment page.
      const lastPayment = !attempt
        ? null
        : attempt.outcome === "duplicate" || attempt.outcome === "mismatch"
          ? attempt.outcome
          : invoice.status !== "paid" && confirming.has(invoice.id)
            ? "confirming"
            : invoice.status !== "paid" && attempt.failureCode
              ? "failed"
              : null;
      return { invoice, lines, lastPayment, receiptNumber: receipt?.number ?? null, _perm };
    });

    app.get("/api/v1/workspace/billing/invoices/:invoiceId/receipt", { schema: { params: z.object({ invoiceId: z.string().min(1) }) } }, async (request) => {
      const { repo, _perm } = await billingReader(request);
      const invoice = await invoiceRow(repo, request.params.invoiceId);
      const [receipt] = await repo
        .select({ number: billingReceipts.number, issuedAt: billingReceipts.issuedAt, seller: billingReceipts.seller, buyer: billingReceipts.buyer })
        .from(billingReceipts)
        .where(eq(billingReceipts.invoiceId, invoice.id))
        .limit(1);
      if (!receipt) throw new ApiHttpError(404, "RECEIPT_NOT_FOUND", "There is no receipt until the invoice is paid.");
      const lines = await repo
        .select({ description: workspaceInvoiceLines.description, amountCents: workspaceInvoiceLines.amountCents })
        .from(workspaceInvoiceLines)
        .where(eq(workspaceInvoiceLines.invoiceId, invoice.id))
        .orderBy(workspaceInvoiceLines.position);
      return { receipt, invoice, lines, _perm };
    });

    app.patch("/api/v1/workspace/billing/profile", { schema: { body: billingDetailsSchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo, actor } = authz;
      await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "billing_pay");
      const { expectedRowVersion, ...details } = request.body;
      return repo.transaction(async (tx) => {
        await lockWorkspace(tx);
        const [current] = await tx.select().from(workspaceBillingProfiles).limit(1);
        // No row yet reads as version 0.
        if ((current?.rowVersion ?? 0) !== expectedRowVersion) {
          throw new ApiHttpError(409, "STALE_RESOURCE", "These details changed meanwhile. Reload and try again.");
        }
        const [saved] = current
          ? await tx
              .update(workspaceBillingProfiles)
              .set({ ...details, rowVersion: current.rowVersion + 1, updatedAt: new Date() })
              .where(eq(workspaceBillingProfiles.id, current.id))
              .returning()
          : await tx.insert(workspaceBillingProfiles).values({ id: generateId(), ...details }).returning();
        // Which fields, never what is in them.
        await tx.insert(auditLogs).values({
          id: generateId(),
          actorUserId: actorUserId(actor)!,
          action: "billing.profile_updated",
          targetType: "billing_profile",
          targetId: saved!.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: { fields: Object.keys(details) },
        });
        return { profile: detailsOf(saved!) };
      });
    });

    app.get("/api/v1/workspace/billing", async (request) => {
      const { repo, workspaceId, _perm } = await billingReader(request);

      const [ws, usage, snapshots, invoices, [profile]] = await Promise.all([
        repo
          .select({ planConfig: workspaces.planConfig, status: workspaces.status })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1),
        repo.storageUsage(),
        // Named, so that a new column is not sent without being asked for.
        repo
          .select({
            id: storageUsageSnapshots.id,
            workspaceId: storageUsageSnapshots.workspaceId,
            billedBytes: storageUsageSnapshots.billedBytes,
            previewBytes: storageUsageSnapshots.previewBytes,
            egressBytes: storageUsageSnapshots.egressBytes,
            snapshotDate: storageUsageSnapshots.snapshotDate,
            createdAt: storageUsageSnapshots.createdAt,
            quotaBytes: storageUsageSnapshots.quotaBytes,
          })
          .from(storageUsageSnapshots)
          .where(eq(storageUsageSnapshots.workspaceId, workspaceId))
          .orderBy(desc(storageUsageSnapshots.snapshotDate))
          .limit(30),
        recentInvoices(repo, workspaceId),
        repo.select().from(workspaceBillingProfiles).limit(1),
      ]);
      const currency = planConfig_currency(ws[0]?.planConfig);

      const planConfig = ws[0]?.planConfig ?? {
        tierName: "standard",
        storageQuotaBytes: 500_000_000_000,
        burstPercent: 10,
        overageEnabled: false,
      };
      const quotaState = computeStorageQuotaState({ ...planConfig, billedBytes: usage.billedBytes });

      return {
        planConfig,
        workspaceStatus: ws[0]?.status ?? "active",
        billedBytes: usage.billedBytes,
        deletedBytes: usage.deletedBytes,
        previewBytes: usage.previewBytes,
        quotaState,
        snapshots,
        invoices,
        profile: detailsOf(profile),
        nextInvoiceDate: profile?.automatic ? profile.nextPeriodStart : null,
        /** The providers that can take this plan's currency. */
        providers: currency && deps.providers[CURRENCY_PROVIDER[currency]] ? [CURRENCY_PROVIDER[currency]] : [],
        _perm,
      };
    });

    // §5.7: paying is allowed in a read-only workspace. The body names only the
    // provider; anything else the client sends (an amount) is dropped.
    const auditOf = (request: FastifyRequest, userId: string) => ({ actorUserId: userId, ipAddress: getClientIp(request), userAgent: getUserAgent(request) });
    const payer = async (request: FastifyRequest, action: "billing_pay" | "billing_purchase_storage") => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo, actor } = authz;
      await authz.authorize({ kind: "workspace", id: repo.workspaceId }, action);
      const userId = actorUserId(actor)!;
      return { repo, userId, audit: auditOf(request, userId) };
    };

    app.post(
      "/api/v1/workspace/billing/invoices",
      { schema: { body: planCheckoutSchema } },
      async (request, reply) => {
        const { repo, userId, audit } = await payer(request, "billing_pay");
        const { provider } = request.body;
        return idempotently(repo, request, reply, userId, async (complete) =>
          pay(repo, {
            provider,
            providers: deps.providers,
            billingPage: await billingPageOf(repo, deps.domainConfig),
            known: await unpaidPlanInvoice(repo),
            // The invoice that is unpaid; only a manual workspace with none gets a new one (D17).
            resolve: async (tx) => {
              const unpaid = await unpaidPlanInvoice(tx);
              if (unpaid) return { invoiceId: unpaid, created: false };
              const [profile] = await tx.select({ automatic: workspaceBillingProfiles.automatic }).from(workspaceBillingProfiles).limit(1);
              if (profile?.automatic) {
                throw new ApiHttpError(409, "PLAN_INVOICED_AUTOMATICALLY", "Your plan is invoiced every month. There is nothing to pay now.");
              }
              const { amountCents, currency, tierName } = await planPrice(tx);
              if (!isBillingCurrency(currency)) throw new ApiHttpError(422, "PROVIDER_NOT_AVAILABLE", "This payment method isn't available for your currency.");
              const created = await insertInvoice(tx, {
                kind: "plan",
                currency,
                provider,
                charges: [{ kind: "plan", description: `${tierName} plan`, quantity: 1, amountCents, detail: { tierName } }],
                taxRateBp: await taxRateOf(tx),
              });
              await auditNewInvoice(tx, audit, "billing.invoice_created", created.id, { amountCents: created.amountCents, currency, provider, plan: tierName });
              return { invoiceId: created.id, created: true };
            },
            respond: (invoice, page) => ({ invoice, checkoutUrl: page.url }),
            complete,
          }),
        );
      },
    );

    app.post(
      "/api/v1/workspace/billing/invoices/:invoiceId/checkout",
      { schema: { params: z.object({ invoiceId: z.string().min(1) }), body: invoiceCheckoutSchema } },
      async (request, reply) => {
        const { repo, userId } = await payer(request, "billing_pay");
        const { invoiceId } = request.params;
        // Another workspace's invoice is 404 before anything else happens.
        await invoiceRow(repo, invoiceId);
        return idempotently(repo, request, reply, userId, async (complete) =>
          pay(repo, {
            provider: request.body.provider,
            providers: deps.providers,
            billingPage: await billingPageOf(repo, deps.domainConfig),
            known: invoiceId,
            resolve: async () => ({ invoiceId, created: false }),
            respond: (_invoice, page) => ({ url: page.url, expiresAt: page.expiresAt }),
            complete,
          }),
        );
      },
    );

    // The amount is the plan's price times the GB; a client amount is dropped.
    // Capacity is only granted by the confirmed payment webhook.
    app.post(
      "/api/v1/workspace/billing/storage",
      { schema: { body: purchaseStorageSchema } },
      async (request, reply) => {
        const { repo, userId, audit } = await payer(request, "billing_purchase_storage");
        const { gigabytes, provider } = request.body;
        return idempotently(repo, request, reply, userId, async (complete) =>
          pay(repo, {
            provider,
            providers: deps.providers,
            billingPage: await billingPageOf(repo, deps.domainConfig),
            known: null,
            resolve: async (tx) => ({ invoiceId: await orderStorage(tx, gigabytes, provider, audit), created: true }),
            respond: (invoice, page) => ({ invoice, checkoutUrl: page.url }),
            complete,
          }),
        );
      },
    );

    // The webhook signs its raw bytes, so this route keeps them as text: its
    // own parser (encapsulated here) does not parse JSON at all. The body is
    // parsed only once the signature over those bytes has passed.
    await app.register(async (plain) => {
      const webhooks = plain.withTypeProvider<ZodTypeProvider>();
      // A provider sends bursts from a few addresses and counts a 429 as a failure, so a signed
      // delivery is never limited. Refused ones are, with the server's own limit per address.
      const countRefused = plain.createRateLimit({ keyGenerator: (request) => `webhook-refused:${request.ip}` });
      webhooks.removeContentTypeParser("application/json");
      webhooks.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => {
        rawBodies.set(request, body as Buffer);
        done(null, undefined);
      });
      webhooks.post(
        "/api/v1/webhooks/billing/:provider",
        {
          schema: {
            params: z.object({
              provider: z.enum(BILLING_PROVIDERS),
            }),
          },
          config: { rateLimit: false },
          // Before parsing and validation: an unsigned delivery learns nothing,
          // not even whether its body is JSON. No secret configured refuses all.
          preValidation: async (request) => {
            const header = (name: string) => {
              const value = request.headers[name];
              return typeof value === "string" ? value : undefined;
            };
            const { provider } = request.params as { provider: BillingProviderName };
            const raw = rawBodies.get(request) ?? Buffer.alloc(0);
            const refuse = async (): Promise<never> => {
              const count = await countRefused(request);
              if (!count.isAllowed && count.isExceeded) throw rateLimited(count.ttl / 1000);
              throw new ApiHttpError(401, "INVALID_SIGNATURE", "Webhook signature invalid.");
            };
            // The params are not validated yet, and `deps.providers` answers to any object's names.
            if (!BILLING_PROVIDERS.includes(provider)) await refuse();
            // A provider's own message is told by its signature header.
            if (provider !== "manual" && (header("stripe-signature") ?? header("x-razorpay-signature")) !== undefined) {
              if (!deps.providers[provider]?.verify(raw, request.headers)) await refuse();
              return;
            }
            const valid =
              deps.domainConfig.nodeEnv !== "production" &&
              verifyBillingWebhook({
                secret: deps.webhookSecret,
                rawBody: raw.toString("utf8"),
                signature: header("x-billing-signature"),
                timestamp: header("x-billing-timestamp"),
              });
            if (!valid) await refuse();
            let body: unknown;
            try {
              body = JSON.parse(raw.toString("utf8"));
            } catch {
              throw new ApiHttpError(400, "INVALID_JSON", "The webhook body is not valid JSON.");
            }
            const envelope = billingWebhookSchema.safeParse(body);
            if (!envelope.success) throw new ApiHttpError(400, "VALIDATION_ERROR", "Request validation failed.");
            request.body = envelope.data as typeof request.body;
          },
        },
        async (request) => {
          const provider = request.params.provider as BillingProviderName;
          // Only the envelope leaves a body here; a provider's message is read from its bytes.
          if (!request.body) {
            const name = provider as OnlineProvider;
            const webhook = deps.providers[name]!.read(rawBodies.get(request)!);
            if (!webhook) throw new ApiHttpError(400, "INVALID_JSON", "The webhook body is not a message of this provider.");
            if (webhook.testMode && deps.domainConfig.nodeEnv === "production") {
              throw new ApiHttpError(400, "TEST_MODE_MESSAGE", "Test mode messages are refused.");
            }
            return applyProviderMessage(deps.db, deps.providers, name, webhook, (line) => request.log.warn(line));
          }
          const { eventId, eventType, workspaceId, invoiceId, amountCents, currency, occurredAt } = request.body as z.infer<typeof billingWebhookSchema>;
          const overageToggle =
            eventType === "subscription.overage_enabled" || eventType === "subscription.overage_disabled";
          if (eventType === "invoice.paid" && (!invoiceId || amountCents === undefined || !currency)) {
            throw new ApiHttpError(
              400,
              "INVALID_PAYMENT_EVENT",
              "A payment event needs invoiceId, amountCents and currency.",
            );
          }
          if (overageToggle && !occurredAt) {
            throw new ApiHttpError(400, "INVALID_SUBSCRIPTION_EVENT", "A subscription event needs occurredAt.");
          }

          // One transaction: the event id is claimed first (ON CONFLICT DO
          // NOTHING), then the change is made. A concurrent duplicate waits on
          // the claim and then does nothing; a delivery that fails rolls the
          // claim back, so the provider can retry it.
          const repo = repository.systemScope(workspaceId, "billing webhook");
          const outcome = await repo.transaction(async (tx) => {
            // Lock order (§6.6): the workspace row first, FOR NO KEY UPDATE:
            // deliveries for one workspace take turns without blocking the
            // key-share locks of the workspace's ordinary inserts.
            const [ws] = await tx
              .select({ id: workspaces.id })
              .from(workspaces)
              .where(eq(workspaces.id, workspaceId))
              .for("no key update");
            if (!ws) return { kind: "no_workspace" as const };
            const [claim] = await tx
              .insert(billingWebhookEvents)
              .values({
                id: generateId(),
                provider,
                eventId,
                eventType,
                payload: request.body as Record<string, unknown>,
                occurredAt: occurredAt ? new Date(occurredAt) : null,
              })
              .onConflictDoNothing({ target: [billingWebhookEvents.provider, billingWebhookEvents.eventId] })
              .returning({ id: billingWebhookEvents.id });
            if (!claim) return { kind: "duplicate" as const };

            if (eventType === "invoice.paid") {
              const result = await confirmPayment(tx, {
                eventId,
                invoiceId: invoiceId!,
                amountCents: amountCents!,
                currency: currency!,
              });
              return { kind: "paid" as const, result };
            }
            if (eventType === "invoice.payment_failed" && invoiceId) {
              const [invoice] = await tx
                .select({ id: workspaceInvoices.id })
                .from(workspaceInvoices)
                .where(eq(workspaceInvoices.id, invoiceId))
                .limit(1);
              if (!invoice) throw new ApiHttpError(404, "INVOICE_NOT_FOUND", "Invoice not found.");
              return { kind: "failed" as const, applied: await failPayment(tx, eventId, invoiceId) };
            }
            if (overageToggle) {
              // Toggles can arrive out of order: one older than a toggle
              // already recorded for this workspace changes nothing. The
              // workspace lock above makes toggles take turns.
              const [newer] = await tx
                .select({ id: billingWebhookEvents.id })
                .from(billingWebhookEvents)
                .where(
                  and(
                    inArray(billingWebhookEvents.eventType, [
                      "subscription.overage_enabled",
                      "subscription.overage_disabled",
                    ]),
                    gt(billingWebhookEvents.occurredAt, new Date(occurredAt!)),
                    not(eq(billingWebhookEvents.id, claim.id)),
                  ),
                )
                .limit(1);
              if (newer) return { kind: "other" as const, applied: false };
              await mergePlanConfig(tx, { overageEnabled: eventType === "subscription.overage_enabled" });
            }
            return { kind: "other" as const, applied: true };
          });

          if (outcome.kind === "no_workspace") return { ok: true, deduplicated: false };
          if (outcome.kind === "duplicate") return { ok: true, deduplicated: true };

          const applied = outcome.kind === "paid" ? outcome.result.outcome === "paid" : outcome.applied;
          return { ok: true, deduplicated: false, applied };
        },
      );
    });
  };
}
