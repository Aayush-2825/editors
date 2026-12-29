/**
 * Lookups that run before the workspace is known, so they cannot go through a
 * scope (§5.3). Import as `@repo/db/lookups`. Each takes the smallest input,
 * returns the smallest result and always includes `workspaceId`, so that the
 * caller continues inside `scoped()` or `systemScope()`.
 */
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, lt, lte, min, or, sql, sum } from "drizzle-orm";
import { rawDatabase, type Database } from "./handle.js";
import { keyset } from "./pagination.js";
import { sumBilledStorage } from "./repository/storage-usage.js";
import {
  billingPaymentAttempts,
  emailDeliveries,
  invitations,
  notificationPreferences,
  scripts,
  sessions,
  uploadSessions,
  shareLinks,
  workspaceInvoices,
  workspaceMembers,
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

/** Exempt: a guest's "stop these emails" link names the mail it came in, under a signature the caller checked. */
export async function findEmailDeliveryById(db: Database, deliveryId: string): Promise<{ workspaceId: string } | null> {
  const [delivery] = await rawDatabase(db)
    .select({ workspaceId: emailDeliveries.workspaceId })
    .from(emailDeliveries)
    .where(eq(emailDeliveries.id, deliveryId))
    .limit(1);
  return delivery ?? null;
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
 * Exempt: the platform billing console lists storage used per workspace, and
 * platform code may not read tenant content (D17). Returns totals only, of one
 * workspace, some or all; a workspace that stores nothing has no row. The same sum as
 * `storageUsage()` of a scope, which everything that has a workspace uses.
 */
export async function sumBilledStorageByWorkspace(
  db: Database,
  of?: string | readonly string[],
): Promise<{ workspaceId: string; billedBytes: number; previewBytes: number }[]> {
  return sumBilledStorage(rawDatabase(db), of);
}

/**
 * Exempt: a page of the platform console's list of workspaces. Counts only; a
 * workspace without a member or a pending invitation is left out of that map.
 */
export async function countPeopleByWorkspace(db: Database, workspaceIds: readonly string[]) {
  const ids = [...workspaceIds];
  const [members, invited] = await Promise.all([
    rawDatabase(db)
      .select({ workspaceId: workspaceMembers.workspaceId, count: count() })
      .from(workspaceMembers)
      .where(inArray(workspaceMembers.workspaceId, ids))
      .groupBy(workspaceMembers.workspaceId),
    rawDatabase(db)
      .select({ workspaceId: invitations.workspaceId, count: count() })
      .from(invitations)
      .where(and(inArray(invitations.workspaceId, ids), eq(invitations.status, "pending")))
      .groupBy(invitations.workspaceId),
  ]);
  const byWorkspace = (rows: typeof members) => new Map(rows.map((row) => [row.workspaceId, row.count]));
  return { members: byWorkspace(members), pendingInvitations: byWorkspace(invited) };
}

/**
 * Exempt: a page of the platform billing console. What each workspace has still
 * to pay, a row for each currency, the one owed longest first.
 */
export function sumUnpaidInvoicesByWorkspace(db: Database, workspaceIds: readonly string[]) {
  const unpaid = (status: "open" | "overdue") => sql<number>`count(*) filter (where ${eq(workspaceInvoices.status, status)})::int`;
  return rawDatabase(db)
    .select({
      workspaceId: workspaceInvoices.workspaceId,
      currency: workspaceInvoices.currency,
      amountCents: sum(workspaceInvoices.amountCents).mapWith(Number),
      open: unpaid("open"),
      overdue: unpaid("overdue"),
      oldestDueAt: min(workspaceInvoices.dueAt),
    })
    .from(workspaceInvoices)
    .where(and(inArray(workspaceInvoices.workspaceId, [...workspaceIds]), inArray(workspaceInvoices.status, ["open", "overdue"])))
    .groupBy(workspaceInvoices.workspaceId, workspaceInvoices.currency)
    .orderBy(min(workspaceInvoices.dueAt), workspaceInvoices.currency);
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

/**
 * Exempt: a session belongs to a person, not a workspace. Which of these sessions still stand,
 * as the database has them now: a cached session cookie outlives a revoked one.
 */
export async function liveSessionIds(db: Database, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await rawDatabase(db)
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(inArray(sessions.id, [...ids]), gt(sessions.expiresAt, new Date())));
  return new Set(rows.map((row) => row.id));
}

/**
 * The payment page a provider's signed message is about: by the provider's own
 * id, else by our reference inside the message, else by the payment's id. Never
 * by a workspace or invoice id someone could type.
 */
export async function findPaymentAttempt(
  db: Database,
  provider: "stripe" | "razorpay",
  by: { readonly externalId?: string | null; readonly reference?: string | null; readonly paymentId?: string | null },
): Promise<{ id: string; workspaceId: string; invoiceId: string } | null> {
  const columns = { id: billingPaymentAttempts.id, workspaceId: billingPaymentAttempts.workspaceId, invoiceId: billingPaymentAttempts.invoiceId };
  const tries = [
    by.externalId ? eq(billingPaymentAttempts.externalId, by.externalId) : null,
    by.reference ? eq(billingPaymentAttempts.id, by.reference) : null,
    by.paymentId ? eq(billingPaymentAttempts.externalPaymentId, by.paymentId) : null,
  ];
  for (const where of tries) {
    if (!where) continue;
    const [row] = await rawDatabase(db).select(columns).from(billingPaymentAttempts).where(and(eq(billingPaymentAttempts.provider, provider), where)).limit(1);
    if (row) return row;
  }
  return null;
}

/**
 * Exempt: the platform console's list of payment problems across workspaces,
 * newest first: paid twice, another amount, or seen paid at the provider with no
 * message. Billing data only, and never a page's address.
 */
export async function listBillingAttention(db: Database, page: { readonly limit: number; readonly cursor?: string }) {
  const attempts = billingPaymentAttempts;
  const keys = keyset({ list: "billing-attention", sortBy: attempts.createdAt, id: attempts.id, direction: "desc", ...page });
  const rows = await rawDatabase(db)
    .select({
      id: attempts.id,
      workspaceId: attempts.workspaceId,
      workspaceName: workspaces.name,
      invoiceId: attempts.invoiceId,
      invoiceNumber: workspaceInvoices.number,
      provider: attempts.provider,
      externalId: attempts.externalId,
      externalPaymentId: attempts.externalPaymentId,
      amountCents: attempts.amountCents,
      currency: attempts.currency,
      outcome: attempts.outcome,
      providerPaidSeenAt: attempts.providerPaidSeenAt,
      createdAt: attempts.createdAt,
      cursorKey: keys.key,
    })
    .from(attempts)
    .innerJoin(workspaces, eq(workspaces.id, attempts.workspaceId))
    .innerJoin(workspaceInvoices, eq(workspaceInvoices.id, attempts.invoiceId))
    .where(
      and(
        isNull(attempts.resolvedAt),
        or(inArray(attempts.outcome, ["duplicate", "mismatch"]), and(isNotNull(attempts.providerPaidSeenAt), isNull(attempts.outcome))),
        keys.after,
      ),
    )
    .orderBy(...keys.orderBy)
    .limit(keys.fetch);
  return keys.page(rows, (row) => row.id);
}
