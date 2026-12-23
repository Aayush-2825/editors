/** Sending an invitation, the first time or again (A9.1): one pending row per address. */
import {
  and,
  auditLogs,
  desc,
  eq,
  equalsIgnoreCase,
  generateId,
  invitations,
  workspaceMembers,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import type { InvitationConflictCode } from "@repo/shared";
import { ApiHttpError, isUniqueViolation } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import type { AuditSource } from "./support.js";

/** The partial unique index of migration 0019: one pending invitation per address. */
const PENDING_INVITATION_INDEX = "invitations_pending_workspace_email_uidx";
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type NewInvitation = Omit<typeof invitations.$inferInsert, "id" | "workspaceId" | "status" | "expiresAt">;
type Invitation = typeof invitations.$inferSelect;

export interface SendInvitation<T> {
  readonly invitation: NewInvitation;
  readonly audit: AuditSource & { readonly action: "member.invited" | "invitation.resent" };
  /** Runs once the address's pending row is cancelled, so after any accept that held it. */
  readonly check?: (tx: ScopedRepository) => Promise<void>;
  /** The last thing in the transaction. */
  readonly finish: (tx: ScopedRepository, sent: Invitation) => Promise<T>;
}

/**
 * Cancels the address's pending invitation and inserts the new one. A parallel
 * send that commits between the two makes the insert fail on the index; the
 * transaction is rolled back and tried once more, which then cancels that row.
 */
export async function sendInvitation<T>(repo: ScopedRepository, { invitation, audit, check, finish }: SendInvitation<T>): Promise<T> {
  const sendOnce = () =>
    repo.transaction(async (tx) => {
      await tx
        .update(invitations)
        .set({ status: "canceled" })
        .where(and(equalsIgnoreCase(invitations.email, invitation.email), eq(invitations.status, "pending")));
      await check?.(tx);
      const [sent] = await tx
        .insert(invitations)
        .values({ ...invitation, id: generateId(), status: "pending", expiresAt: new Date(Date.now() + INVITE_TTL_MS) })
        .returning();
      await tx.insert(auditLogs).values({
        id: generateId(),
        actorUserId: audit.actorUserId,
        action: audit.action,
        targetType: "invitation",
        targetId: sent!.id,
        ipAddress: audit.ipAddress ?? null,
        userAgent: audit.userAgent ?? null,
        metadata: {
          email: sent!.email,
          role: sent!.role,
          clientId: sent!.clientId,
          projectIds: sent!.projectIds,
        },
      });
      return finish(tx, sent!);
    });
  try {
    return await sendOnce();
  } catch (error) {
    if (!isUniqueViolation(error, [PENDING_INVITATION_INDEX])) throw error;
  }
  try {
    return await sendOnce();
  } catch (error) {
    if (!isUniqueViolation(error, [PENDING_INVITATION_INDEX])) throw error;
    const conflict: InvitationConflictCode = "INVITATION_SEND_CONFLICT";
    throw new ApiHttpError(409, conflict, "Another invitation for this address was sent at the same time. Try again.");
  }
}

/**
 * The console's second chance for a workspace whose first owner never came: the
 * same address, a new link, seven more days. The mail is queued as the last step
 * of the transaction, so an answer that says "sent" is never stored for a mail that
 * was not. A commit that then fails leaves a mail with a dead link; the request
 * answers an error, and sending again mails a good one.
 */
export async function resendOwnerInvitation(
  repo: ScopedRepository,
  audit: AuditSource & { readonly actorUserId: string },
  mail: (sent: Invitation) => Promise<void>,
  complete: Complete,
) {
  const [last] = await repo
    .select()
    .from(invitations)
    .where(eq(invitations.role, "agency_owner"))
    .orderBy(desc(invitations.createdAt), desc(invitations.id))
    .limit(1);
  const noOwnerYet = async (scope: ScopedRepository) => {
    const [owner] = await scope
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.role, "agency_owner"))
      .limit(1);
    const code: InvitationConflictCode = "INVITATION_NOT_PENDING";
    if (owner) throw new ApiHttpError(409, code, "This workspace already has an owner.");
  };
  await noOwnerYet(repo);
  if (!last) throw new ApiHttpError(404, "INVITATION_NOT_FOUND", "Invitation not found.");

  const { email, role, employmentType, clientId, projectIds } = last;
  return sendInvitation(repo, {
    invitation: { email, role, employmentType, clientId, projectIds, inviterId: audit.actorUserId },
    audit: { ...audit, action: "invitation.resent" },
    check: noOwnerYet,
    finish: async (tx, sent) => {
      const [workspace] = await tx.select().from(workspaces).where(eq(workspaces.id, tx.workspaceId)).limit(1);
      const body = { workspace: workspace!, ownerInvitation: { email: sent.email, status: sent.status, expiresAt: sent.expiresAt } };
      await complete(tx, body);
      await mail(sent);
      return body;
    },
  });
}
