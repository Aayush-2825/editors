/**
 * Lookups that run before the workspace is known, so they cannot go through a
 * scope (§5.3). Import as `@repo/db/lookups`. Each takes the smallest input,
 * returns the smallest result and always includes `workspaceId`, so that the
 * caller continues inside `scoped()` or `systemScope()`.
 */
import { and, eq, gt } from "drizzle-orm";
import type { Database } from "./client.js";
import {
  invitations,
  notificationPreferences,
  shareLinks,
  workspaceMembers,
  workspaces,
} from "./schema/tables.js";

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

/** Exempt: a request names its workspace by slug, before any tenant context exists. */
export async function findWorkspaceBySlug(
  db: Database,
  slug: string,
): Promise<{ workspaceId: string; status: string } | null> {
  const [workspace] = await db
    .select({ workspaceId: workspaces.id, status: workspaces.status })
    .from(workspaces)
    .where(eq(workspaces.slug, slug.trim().toLowerCase()))
    .limit(1);
  return workspace ?? null;
}

/** Exempt: builds the tenant context that every scope is made from. */
export { resolveTenantContext } from "./helpers.js";

/** Exempt: a guest presents only the share token; no session or workspace exists. */
export async function findShareLinkByTokenHash(
  db: Database,
  tokenHash: string,
): Promise<{ id: string; workspaceId: string } | null> {
  const [link] = await db
    .select({ id: shareLinks.id, workspaceId: shareLinks.workspaceId })
    .from(shareLinks)
    .where(eq(shareLinks.tokenHash, tokenHash))
    .limit(1);
  return link ?? null;
}

/** Exempt: an invitee opens the invitation before belonging to its workspace. */
export async function findInvitationById(
  db: Database,
  invitationId: string,
): Promise<{ workspaceId: string } | null> {
  const [invitation] = await db
    .select({ workspaceId: invitations.workspaceId })
    .from(invitations)
    .where(eq(invitations.id, invitationId))
    .limit(1);
  return invitation ?? null;
}

/** Exempt: unsubscribe links are followed from email, without a session. */
export async function findNotificationPreferencesByToken(
  db: Database,
  unsubscribeToken: string,
): Promise<{ id: string; workspaceId: string } | null> {
  const [preferences] = await db
    .select({
      id: notificationPreferences.id,
      workspaceId: notificationPreferences.workspaceId,
    })
    .from(notificationPreferences)
    .where(eq(notificationPreferences.unsubscribeToken, unsubscribeToken))
    .limit(1);
  return preferences ?? null;
}

/** Exempt: a signed-in person's own memberships, which span workspaces. */
export async function listMembershipsForUser(db: Database, userId: string) {
  return db
    .select({
      id: workspaceMembers.id,
      workspaceId: workspaceMembers.workspaceId,
      workspaceName: workspaces.name,
      workspaceSlug: workspaces.slug,
      workspaceStatus: workspaces.status,
      role: workspaceMembers.role,
      employmentType: workspaceMembers.employmentType,
      clientId: workspaceMembers.clientId,
      createdAt: workspaceMembers.createdAt,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(eq(workspaceMembers.userId, userId));
}
