/**
 * Closing a payment page that must no longer take money (BILLING-AUTOMATION-PLAN
 * §5.1): before a void, before a second page, and after a payment. The provider
 * is asked without any lock held; what it answered is stored under the
 * workspace's.
 */
import { and, billingPaymentAttempts, eq, inArray, workspaces, type ScopedRepository } from "@repo/db";

export interface PageCloser {
  closePage(externalId: string): Promise<"closed" | "paid">;
}
export type PageClosers = Partial<Record<string, PageCloser>>;

/** `free`: no page of ours can take money. `paid`: it already did. `unanswered`: it still may. */
export type ClosedPage = "free" | "paid" | "unanswered";

const LIVE = ["creating", "open"] as const;

export async function closeLivePage(repo: ScopedRepository, pages: PageClosers, invoiceId: string, now: Date = new Date()): Promise<ClosedPage> {
  const [live] = await repo
    .select()
    .from(billingPaymentAttempts)
    .where(and(eq(billingPaymentAttempts.invoiceId, invoiceId), inArray(billingPaymentAttempts.status, [...LIVE])))
    .limit(1);
  // A page that was never stored has no address anyone was given.
  if (!live?.externalId) return "free";
  const provider = pages[live.provider];
  let answer: "closed" | "paid" | null = null;
  try {
    answer = (await provider?.closePage(live.externalId)) ?? null;
  } catch {
    answer = null;
  }
  // Past its time the provider has closed it by itself.
  if (answer === null) return live.expiresAt && live.expiresAt <= now ? "free" : "unanswered";

  await repo.transaction(async (tx) => {
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, tx.workspaceId)).for("no key update");
    await tx
      .update(billingPaymentAttempts)
      // Kept as a fact for the console; only the signed message pays an invoice.
      .set(answer === "paid" ? { providerPaidSeenAt: now } : { status: live.expiresAt && live.expiresAt <= now ? "expired" : "abandoned" })
      .where(and(eq(billingPaymentAttempts.id, live.id), inArray(billingPaymentAttempts.status, [...LIVE])));
  });
  return answer === "paid" ? "paid" : "free";
}
