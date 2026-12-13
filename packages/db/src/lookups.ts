/**
 * Lookups that run before the workspace is known, so they cannot go through a
 * scope (§5.3). Import as `@repo/db/lookups`. Each takes the smallest input,
 * returns the smallest result and always includes `workspaceId`, so that the
 * caller continues inside `scoped()` or `systemScope()`.
 */
import { and, eq, gt } from "drizzle-orm";
import type { Database } from "./client.js";
import { invitations } from "./schema/tables.js";

/** Exempt: sign-up runs before the person belongs to any workspace. */
export async function findPendingInvitationByEmail(
  db: Database,
  email: string,
): Promise<{ workspaceId: string } | null> {
  const [invitation] = await db
    .select({ workspaceId: invitations.workspaceId })
    .from(invitations)
    .where(
      and(
        eq(invitations.email, email),
        eq(invitations.status, "pending"),
        gt(invitations.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return invitation ?? null;
}
