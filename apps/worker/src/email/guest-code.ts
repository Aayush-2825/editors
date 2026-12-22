/**
 * The mail with a guest's code (B6b). `email_deliveries` keeps whether it went
 * out, for the share registry; the code itself is only in the job and the mail.
 */
import { and, createRepository, emailDeliveries, eq, inArray, type Database } from "@repo/db";
import type { EmailJobPayload } from "./types.js";

export type GuestCodeJob = Extract<EmailJobPayload, { type: "guest_code" }>;

export async function deliverGuestCode(
  db: Database,
  job: GuestCodeJob,
  send: () => Promise<{ messageId?: string }>,
  now = new Date(),
): Promise<{ messageId?: string }> {
  const repo = createRepository(db).systemScope(job.workspaceId, "guest code mail");
  const expired = new Date(job.expiresAt) <= now;
  // A job that is delivered twice sends once: only a waiting or failed row is taken.
  const [claimed] = await repo
    .update(emailDeliveries)
    .set({
      status: expired ? "suppressed" : "sending",
      lastError: expired ? "the code expired before it was sent" : null,
      updatedAt: now,
    })
    .where(and(eq(emailDeliveries.id, job.deliveryId), inArray(emailDeliveries.status, ["pending", "failed"])))
    .returning({ id: emailDeliveries.id, attempts: emailDeliveries.attempts });
  if (!claimed || expired) return {};

  const mark = (set: Partial<typeof emailDeliveries.$inferInsert>) =>
    repo
      .update(emailDeliveries)
      .set({ attempts: claimed.attempts + 1, updatedAt: new Date(), ...set })
      .where(eq(emailDeliveries.id, claimed.id));
  let messageId: string | undefined;
  try {
    ({ messageId } = await send());
  } catch (error) {
    // A mail server may quote what it refused.
    const reason = (error instanceof Error ? error.message : String(error)).replaceAll(job.code, "[code]").slice(0, 2000);
    await mark({ status: "failed", lastError: reason });
    throw new Error(reason);
  }
  await mark({ status: "sent", providerMessageId: messageId ?? null, sentAt: new Date() });
  return { messageId };
}
