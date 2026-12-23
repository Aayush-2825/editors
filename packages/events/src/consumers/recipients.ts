/** What the Inbox and the email consumer share about a person's ongoing conversations. */
import { inArray, workspaceMembers, type ScopedRepository } from "@repo/db";

/** Items about one thing fold together, and a conversation mails once, within this time (F10). */
export const CONVERSATION_WINDOW_MS = 10 * 60_000;

/** Makes the deliveries to these people take turns. In id order, so that two events cannot deadlock. */
export async function lockRecipients(repo: ScopedRepository, userIds: readonly string[]): Promise<void> {
  if (userIds.length === 0) return;
  await repo
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .where(inArray(workspaceMembers.userId, [...new Set(userIds)]))
    .orderBy(workspaceMembers.id)
    .for("no key update");
}
