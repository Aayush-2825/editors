/**
 * Lookups that run before the workspace is known, so they cannot go through a
 * scope (§5.3). Import as `@repo/db/lookups`. Each takes the smallest input,
 * returns the smallest result and always includes `workspaceId`, so that the
 * caller continues inside `scoped()` or `systemScope()`.
 */
import { isDerivedPreviewKey } from "@repo/shared";
import { and, asc, eq, gt, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { generateId } from "./helpers.js";
import { rawDatabase, type Database } from "./handle.js";
import {
  billingWebhookEvents,
  invitations,
  notificationPreferences,
  scripts,
  uploadSessions,
  shareLinks,
  projectFiles as projectFilesTable,
  versions as versionsTable,
  workspaceMembers,
  workspaceResources,
  workspaces,
} from "./schema/tables.js";

/**
 * Exempt: sign-up runs before the person belongs to any workspace. True only
 * for a pending, unexpired invitation with this id addressed to this email
 * (A9: sign-up is bound to the invitation, not just to an invited address).
 */
export async function isInvitationOpenForEmail(
  db: Database,
  invitationId: string,
  email: string,
): Promise<boolean> {
  const [invitation] = await rawDatabase(db)
    .select({ email: invitations.email })
    .from(invitations)
    .where(
      and(
        eq(invitations.id, invitationId),
        eq(invitations.status, "pending"),
        gt(invitations.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return invitation?.email.trim().toLowerCase() === email.trim().toLowerCase();
}

/** Exempt: sign-up runs before the person belongs to any workspace. */
export async function findPendingInvitationByEmail(
  db: Database,
  email: string,
): Promise<{ workspaceId: string } | null> {
  const [invitation] = await rawDatabase(db)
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
  const [workspace] = await rawDatabase(db)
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
  const [link] = await rawDatabase(db)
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
  const [invitation] = await rawDatabase(db)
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
  const [preferences] = await rawDatabase(db)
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
  return rawDatabase(db)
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

/** Exempt: background jobs walk every workspace and then work inside each one. */
export async function listWorkspaceIds(db: Database): Promise<{ workspaceId: string }[]> {
  return rawDatabase(db).select({ workspaceId: workspaces.id }).from(workspaces);
}

/** Exempt: a collaboration connection names only the script it wants to open. */
export async function findScriptWorkspace(
  db: Database,
  scriptId: string,
): Promise<{ workspaceId: string } | null> {
  const [script] = await rawDatabase(db)
    .select({ workspaceId: scripts.workspaceId })
    .from(scripts)
    .where(eq(scripts.id, scriptId))
    .limit(1);
  return script ?? null;
}

/**
 * Exempt: the platform billing console shows storage used per workspace, and
 * platform code may not read tenant content (D17). Returns totals only, of one
 * workspace or all. Versions, project files and workspace resources are billed; derived
 * preview files are counted apart.
 */
export async function sumBilledStorageByWorkspace(
  db: Database,
  workspaceId?: string,
): Promise<{ workspaceId: string; billedBytes: number; previewBytes: number }[]> {
  const raw = rawDatabase(db);
  const [versions, resources, files] = await Promise.all([
    raw
      .select({
        workspaceId: versionsTable.workspaceId,
        sizeBytes: versionsTable.sizeBytes,
        sourceKey: versionsTable.originalKey,
      })
      .from(versionsTable)
      .where(workspaceId ? eq(versionsTable.workspaceId, workspaceId) : undefined),
    raw
      .select({ workspaceId: workspaceResources.workspaceId, sizeBytes: workspaceResources.sizeBytes })
      .from(workspaceResources)
      .where(workspaceId ? eq(workspaceResources.workspaceId, workspaceId) : undefined),
    raw
      .select({ workspaceId: projectFilesTable.workspaceId, sizeBytes: projectFilesTable.sizeBytes })
      .from(projectFilesTable)
      .where(workspaceId ? eq(projectFilesTable.workspaceId, workspaceId) : undefined),
  ]);

  const totals = new Map<string, { billedBytes: number; previewBytes: number }>();
  const add = (id: string, size: number | null, preview: boolean) => {
    const total = totals.get(id) ?? { billedBytes: 0, previewBytes: 0 };
    total[preview ? "previewBytes" : "billedBytes"] += Number(size ?? 0);
    totals.set(id, total);
  };
  for (const v of versions) {
    add(v.workspaceId, v.sizeBytes, Boolean(v.sourceKey && isDerivedPreviewKey(v.sourceKey)));
  }
  for (const r of resources) add(r.workspaceId, r.sizeBytes, false);
  for (const f of files) add(f.workspaceId, f.sizeBytes, false);
  return Array.from(totals, ([id, total]) => ({ workspaceId: id, ...total }));
}

/** Exempt: provider deliveries are de-duplicated before any workspace is trusted. */
export async function findBillingWebhookEvent(
  db: Database,
  eventId: string,
): Promise<{ workspaceId: string | null } | null> {
  const [event] = await rawDatabase(db)
    .select({ workspaceId: billingWebhookEvents.workspaceId })
    .from(billingWebhookEvents)
    .where(eq(billingWebhookEvents.eventId, eventId))
    .limit(1);
  return event ?? null;
}

/** Exempt: the event log is infrastructure, written by the public webhook route. */
export async function recordBillingWebhookEvent(
  db: Database,
  event: Omit<typeof billingWebhookEvents.$inferInsert, "id">,
): Promise<void> {
  await rawDatabase(db)
    .insert(billingWebhookEvents)
    .values({ id: generateId(), ...event })
    .onConflictDoNothing();
}

/** Exempt: the janitor walks every workspace's abandoned upload sessions, then works inside each one. */
export async function listAbandonedUploadSessions(
  db: Database,
  now: Date,
  limit: number,
): Promise<{ id: string; workspaceId: string }[]> {
  return rawDatabase(db)
    .select({ id: uploadSessions.id, workspaceId: uploadSessions.workspaceId })
    .from(uploadSessions)
    .where(and(inArray(uploadSessions.status, ["open", "completing"]), lt(uploadSessions.expiresAt, now)))
    .limit(limit);
}

/**
 * Exempt: as above; sessions already closed whose storage cleanup has not
 * finished and is due. A cleanup that keeps failing backs off and, once dead,
 * is left for an operator (A8), so it can never starve newer sessions.
 */
export async function listUncleanedUploadSessions(
  db: Database,
  limit: number,
  now: Date = new Date(),
): Promise<{ id: string; workspaceId: string }[]> {
  return rawDatabase(db)
    .select({ id: uploadSessions.id, workspaceId: uploadSessions.workspaceId })
    .from(uploadSessions)
    .where(
      and(
        inArray(uploadSessions.status, ["aborted", "expired"]),
        isNull(uploadSessions.storageCleanedAt),
        isNull(uploadSessions.cleanupDeadAt),
        or(isNull(uploadSessions.cleanupNextAttemptAt), lte(uploadSessions.cleanupNextAttemptAt, now)),
      ),
    )
    .orderBy(sql`${uploadSessions.cleanupNextAttemptAt} ASC NULLS FIRST`, asc(uploadSessions.id))
    .limit(limit);
}
