/**
 * One press on Pay (BILLING-AUTOMATION-PLAN §5.1), in four steps: look without a
 * lock and close a page that must not stay; under the workspace's lock find the
 * invoice and its attempt; ask the provider for a page with no lock held; store
 * it. The amount sent to a provider is always the invoice's own.
 */
import { ProviderUnavailableError, type PaymentPage, type PaymentProviders } from "@repo/billing";
import { closeLivePage, isBillingCurrency, numberInvoice } from "@repo/commands";
import {
  and,
  billingPaymentAttempts,
  desc,
  eq,
  generateId,
  inArray,
  isNotNull,
  isNull,
  workspaceInvoices,
  type ScopedRepository,
} from "@repo/db";
import { CURRENCY_PROVIDER, type BillingProviderName } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import { invoiceRow, lockWorkspace } from "./billing.js";

/** A page still being made this long after it was asked for was lost. */
const STALE_CREATING_MS = 60 * 60 * 1000;
const UNPAID = ["open", "overdue"] as const;
const LIVE = ["creating", "open"] as const;

export const notPayable = () => new ApiHttpError(409, "INVOICE_NOT_PAYABLE", "This invoice is already paid or was cancelled.");
export const paymentInProgress = () =>
  new ApiHttpError(409, "PAYMENT_IN_PROGRESS", "A payment is being confirmed. This can take a few minutes.");
export const providerUnavailable = () => new ApiHttpError(503, "PAYMENT_PROVIDER_UNAVAILABLE", "The payment page couldn't be opened. Try again.");

export interface PayInput {
  readonly provider: BillingProviderName;
  readonly providers: PaymentProviders;
  readonly billingPage: string;
  /** The invoice if one exists already, to look at before any lock. */
  readonly known: string | null;
  /** Under the workspace's lock: the invoice to pay, `created` when this press wrote it. */
  readonly resolve: (tx: ScopedRepository) => Promise<{ invoiceId: string; created: boolean }>;
  readonly respond: (invoice: Awaited<ReturnType<typeof invoiceRow>>, page: { url: string; expiresAt: string | null }) => object;
  readonly complete: Complete;
}

const liveAttempt = async (repo: ScopedRepository, invoiceId: string) =>
  (
    await repo
      .select()
      .from(billingPaymentAttempts)
      .where(and(eq(billingPaymentAttempts.invoiceId, invoiceId), inArray(billingPaymentAttempts.status, [...LIVE])))
      .orderBy(desc(billingPaymentAttempts.createdAt))
      .limit(1)
  )[0];

/**
 * The provider said it has this money, no message has come and nobody has closed the
 * question: the invoice takes no second payment until then.
 */
export const awaitingMessage = and(
  isNotNull(billingPaymentAttempts.providerPaidSeenAt),
  isNull(billingPaymentAttempts.outcome),
  isNull(billingPaymentAttempts.resolvedAt),
);

export async function pay(repo: ScopedRepository, input: PayInput): Promise<object> {
  const { provider: name, complete } = input;
  const answer = async (tx: ScopedRepository, invoiceId: string, page: { url: string; expiresAt: string | null }) => {
    const body = input.respond(await invoiceRow(tx, invoiceId), page);
    await complete(tx, body);
    return body;
  };

  // Payments recorded by hand have no page at a provider, and so no attempt.
  if (name === "manual") {
    return repo.transaction(async (tx) => {
      await lockWorkspace(tx);
      const { invoiceId, created } = await input.resolve(tx);
      if (created) await numberInvoice(tx, invoiceId);
      return answer(tx, invoiceId, { url: input.billingPage, expiresAt: null });
    });
  }

  // A provider that cannot take the invoice is refused further down, and must not cost it its open page.
  const takes = (currency: string) => Boolean(input.providers[name]) && isBillingCurrency(currency) && CURRENCY_PROVIDER[currency] === name;

  if (input.known && takes((await invoiceRow(repo, input.known)).currency)) {
    const earlier = await liveAttempt(repo, input.known);
    if (earlier?.externalId && (earlier.provider !== name || (earlier.expiresAt && earlier.expiresAt <= new Date()))) {
      const closed = await closeLivePage(repo, input.providers, input.known);
      if (closed === "paid") throw paymentInProgress();
      if (closed === "unanswered") throw providerUnavailable();
    }
  }

  const prepared = await repo.transaction(async (tx) => {
    await lockWorkspace(tx);
    const { invoiceId, created } = await input.resolve(tx);
    const invoice = await invoiceRow(tx, invoiceId);
    if (!UNPAID.some((status) => status === invoice.status)) throw notPayable();
    const provider = input.providers[name];
    if (!provider || !takes(invoice.currency)) {
      throw new ApiHttpError(422, "PROVIDER_NOT_AVAILABLE", "This payment method isn't available for your currency.");
    }
    // A second page could take the money twice.
    const [seen] = await tx
      .select({ id: billingPaymentAttempts.id })
      .from(billingPaymentAttempts)
      .where(and(eq(billingPaymentAttempts.invoiceId, invoiceId), awaitingMessage))
      .limit(1);
    if (seen) throw paymentInProgress();

    const now = new Date();
    const close = (id: string, status: "expired" | "abandoned") =>
      tx.update(billingPaymentAttempts).set({ status }).where(eq(billingPaymentAttempts.id, id));
    let live = await liveAttempt(tx, invoiceId);
    if (live?.status === "open" && live.expiresAt! <= now) {
      // A lost "expired" message never blocks a payment.
      await close(live.id, "expired");
      live = undefined;
    } else if (live && live.provider !== name) {
      // Opened since the look above: it may be paid at any moment.
      if (live.externalId) throw paymentInProgress();
      await close(live.id, "abandoned");
      live = undefined;
    } else if (live?.status === "open") {
      return { done: await answer(tx, invoiceId, { url: live.url!, expiresAt: live.expiresAt!.toISOString() }) };
    } else if (live && now.getTime() - live.createdAt.getTime() >= STALE_CREATING_MS) {
      await close(live.id, "abandoned");
      live = undefined;
    }
    const attempt =
      live ??
      (
        await tx
          .insert(billingPaymentAttempts)
          .values({ id: generateId(), invoiceId, provider: name, amountCents: invoice.amountCents, currency: invoice.currency })
          .returning()
      )[0]!;
    const number = created ? await numberInvoice(tx, invoiceId) : invoice.number;
    return { provider, attempt, invoiceId, description: `Invoice ${number ?? invoiceId}` };
  });
  if ("done" in prepared) return prepared.done!;

  const { provider, attempt, invoiceId } = prepared;
  let page: PaymentPage;
  try {
    page = await provider.createPage({
      reference: attempt.id,
      amountCents: attempt.amountCents,
      currency: attempt.currency,
      description: prepared.description,
      // Says which payment to wait for, and nothing more: only a signed message pays.
      returnUrl: new URL(`/settings/billing?returned=${encodeURIComponent(invoiceId)}`, input.billingPage).toString(),
      cancelUrl: new URL("/settings/billing", input.billingPage).toString(),
    });
  } catch (error) {
    // The attempt stays `creating`: the next press carries on with the same reference.
    if (error instanceof ProviderUnavailableError) throw providerUnavailable();
    throw error;
  }

  const stored = await repo.transaction(async (tx) => {
    await lockWorkspace(tx);
    const invoice = await invoiceRow(tx, invoiceId);
    const [now] = await tx.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.id, attempt.id)).limit(1);
    const payable = UNPAID.some((status) => status === invoice.status);
    if (payable && now!.status === "creating") {
      await tx
        .update(billingPaymentAttempts)
        .set({ status: "open", externalId: page.externalId, url: page.url, expiresAt: page.expiresAt })
        .where(eq(billingPaymentAttempts.id, attempt.id));
      return { body: await answer(tx, invoiceId, { url: page.url, expiresAt: page.expiresAt.toISOString() }) };
    }
    if (payable && now!.status === "open") {
      return { body: await answer(tx, invoiceId, { url: now!.url!, expiresAt: now!.expiresAt!.toISOString() }) };
    }
    if (now!.status === "creating") await tx.update(billingPaymentAttempts).set({ status: "abandoned" }).where(eq(billingPaymentAttempts.id, attempt.id));
    return { refused: payable ? paymentInProgress() : notPayable() };
  });
  if ("refused" in stored) {
    // The invoice was dealt with while the page was being made: it must not take money.
    await provider.closePage(page.externalId).catch(() => undefined);
    throw stored.refused;
  }
  return stored.body!;
}

/** The unpaid plan invoice due first, if there is one. */
export async function unpaidPlanInvoice(repo: ScopedRepository): Promise<string | null> {
  const [row] = await repo
    .select({ id: workspaceInvoices.id })
    .from(workspaceInvoices)
    .where(and(eq(workspaceInvoices.kind, "plan"), inArray(workspaceInvoices.status, [...UNPAID])))
    .orderBy(workspaceInvoices.dueAt, workspaceInvoices.id)
    .limit(1);
  return row?.id ?? null;
}
