/**
 * The daily question to the providers about pages no signed message has settled
 * (BILLING-AUTOMATION-PLAN §5.4). It never marks anything paid: what a provider
 * calls paid is listed for the console, and a page past its time is closed.
 */
import {
  and,
  auditLogs,
  billingPaymentAttempts,
  eq,
  generateId,
  gte,
  inArray,
  isNull,
  lt,
  not,
  workspaceInvoices,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import { closeLivePage, type PageCloser } from "./payment-pages.js";
import { BILLING_JOB } from "./invoicing.js";

export interface PageChecker extends PageCloser {
  pageState(externalId: string): Promise<"paid" | "open" | "closed">;
}
export type PageCheckers = Partial<Record<string, PageChecker>>;

const HOUR_MS = 3_600_000;
const LOOK_BACK_MS = 30 * 24 * HOUR_MS;

export interface PaymentCheckResult {
  /** Attempts first seen paid at the provider now. */
  readonly seenPaid: string[];
}

export async function checkPaymentPages(repo: ScopedRepository, pages: PageCheckers, now: Date = new Date()): Promise<PaymentCheckResult> {
  const attempts = await repo
    .select()
    .from(billingPaymentAttempts)
    .where(
      and(
        not(eq(billingPaymentAttempts.status, "succeeded")),
        isNull(billingPaymentAttempts.providerPaidSeenAt),
        isNull(billingPaymentAttempts.resolvedAt),
        lt(billingPaymentAttempts.createdAt, new Date(now.getTime() - HOUR_MS)),
        gte(billingPaymentAttempts.createdAt, new Date(now.getTime() - LOOK_BACK_MS)),
      ),
    )
    .orderBy(billingPaymentAttempts.id);

  const lockWorkspace = (tx: ScopedRepository) => tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, tx.workspaceId)).for("no key update");

  const seenPaid: string[] = [];
  for (const attempt of attempts) {
    // No lock is held while a provider is asked. One that does not answer is asked again tomorrow.
    const state = attempt.externalId ? await pages[attempt.provider]?.pageState(attempt.externalId).catch(() => null) : null;
    await repo.transaction(async (tx) => {
      await lockWorkspace(tx);
      const [current] = await tx.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.id, attempt.id)).limit(1);
      // Its message may have come meanwhile.
      if (!current || current.status === "succeeded" || current.providerPaidSeenAt) return;
      const set = (values: Partial<typeof billingPaymentAttempts.$inferInsert>) =>
        tx.update(billingPaymentAttempts).set(values).where(eq(billingPaymentAttempts.id, current.id));
      if (state === "paid") {
        await set({ providerPaidSeenAt: now });
        await tx.insert(auditLogs).values({
          id: generateId(),
          actorUserId: null,
          action: "billing.paid_at_provider_seen",
          targetType: "invoice",
          targetId: current.invoiceId,
          metadata: { attemptId: current.id, actor: BILLING_JOB },
        });
        seenPaid.push(current.id);
      } else if (current.status === "open" && current.expiresAt! <= now) {
        await set({ status: "expired" });
      } else if (current.status === "creating") {
        // Older than an hour, so whoever was making its page is gone.
        await set({ status: "abandoned" });
      }
    });
  }

  // A page still open for an invoice that takes no more money, where closing it failed at the time.
  const stale = await repo
    .select({ invoiceId: billingPaymentAttempts.invoiceId })
    .from(billingPaymentAttempts)
    .innerJoin(workspaceInvoices, eq(workspaceInvoices.id, billingPaymentAttempts.invoiceId))
    .where(and(inArray(billingPaymentAttempts.status, ["creating", "open"]), inArray(workspaceInvoices.status, ["paid", "void"])));
  for (const { invoiceId } of stale) await closeLivePage(repo, pages, invoiceId, now);

  return { seenPaid };
}
