/** What a person does with an item of their Inbox: it goes for everything folded into it (F10). */
import { and, coalesceNow, eq, notifications, or, type ScopedRepository } from "@repo/db";
import { ApiHttpError } from "../lib/errors.js";

export type InboxChange = { readonly read: boolean } | { readonly archive: true };

/**
 * The item is locked before the rows folded into it, as the consumer does: what
 * arrives meanwhile either joins the group afterwards or stands by itself.
 */
export async function changeInboxItem(repo: ScopedRepository, input: { userId: string; id: string; change: InboxChange }): Promise<void> {
  const { userId, id, change } = input;
  await repo.transaction(async (tx) => {
    const mine = eq(notifications.userId, userId);
    const [item] = await tx.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.id, id), mine)).for("update");
    if (!item) throw new ApiHttpError(404, "NOTIFICATION_NOT_FOUND", "Notification not found.");
    const set =
      "read" in change
        ? { readAt: change.read ? coalesceNow(notifications.readAt) : null }
        : { archivedAt: coalesceNow(notifications.archivedAt) };
    await tx.update(notifications).set(set).where(and(mine, or(eq(notifications.id, id), eq(notifications.groupedIntoId, id))));
  });
}
