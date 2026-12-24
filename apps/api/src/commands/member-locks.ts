/**
 * Member row locks for routes that remove access or owners (ARCHITECTURE §6.6, lock
 * order: `workspace_members` first, ascending id). Request review holds the seat
 * users' member rows FOR SHARE while it reads their grants, so a route that deletes
 * grants or assignments must hold the member rows FOR UPDATE before it deletes any.
 */
import { and, eq, inArray, or, workspaceMembers, type ScopedRepository } from "@repo/db";

type MemberRow = typeof workspaceMembers.$inferSelect;

/** The member rows, FOR UPDATE in ascending id order; rows that no longer exist are absent. */
export async function lockMemberRows(tx: ScopedRepository, memberIds: readonly string[]): Promise<MemberRow[]> {
  const ids = [...new Set(memberIds)].sort();
  if (ids.length === 0) return [];
  return tx.select().from(workspaceMembers).where(inArray(workspaceMembers.id, ids)).orderBy(workspaceMembers.id).for("update");
}

/**
 * What a member may see changed without a grant row moving (the triggers of 0014
 * see those only). The rows are the locked ones, so each epoch is current.
 */
export async function bumpPermissionEpochs(tx: ScopedRepository, locked: readonly MemberRow[]): Promise<void> {
  for (const row of locked) {
    await tx.update(workspaceMembers).set({ permissionEpoch: row.permissionEpoch + 1 }).where(eq(workspaceMembers.id, row.id));
  }
}

/**
 * The target and every owner of the workspace, locked together in ascending id, so
 * the owner count read afterwards cannot change under a concurrent demotion or removal.
 */
export async function lockOwnersAndTarget(tx: ScopedRepository, targetId: string) {
  const rows = await tx
    .select()
    .from(workspaceMembers)
    .where(or(eq(workspaceMembers.id, targetId), and(eq(workspaceMembers.workspaceId, tx.workspaceId), eq(workspaceMembers.role, "agency_owner"))))
    .orderBy(workspaceMembers.id)
    .for("update");
  return {
    target: rows.find((row) => row.id === targetId) ?? null,
    owners: rows.filter((row) => row.role === "agency_owner"),
  };
}
