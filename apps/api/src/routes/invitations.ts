import type { AppAuth } from "@repo/auth";
import {
  and,
  auditLogs,
  clientProjectAccess,
  consentRecords,
  eq,
  generateId,
  invitations,
  workspaceMembers,
  workspaces,
  type Database,
  createRepository,
  inArray,
  projects,
  users,
  isNull,
  writeAuditLog,
} from "@repo/db";
import { findInvitationById } from "@repo/db/lookups";
import type { InvitationConflictCode } from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ApiHttpError, isForeignKeyViolation, isUniqueViolation } from "../lib/errors.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
} from "../middleware/auth-tenant.js";

/** Joining is consenting to the processing of the account (DPDP Act, section 6): the accept carries it. */
const acceptSchema = z.object({
  consent: z.object({ granted: z.literal(true), policyVersion: z.string().trim().min(1).max(40) }),
});

export interface InvitationRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
}

function notPending(status: string): ApiHttpError {
  const code: InvitationConflictCode = "INVITATION_NOT_PENDING";
  return new ApiHttpError(409, code, `Invitation is already ${status}.`);
}

function alreadyMember(): ApiHttpError {
  const code: InvitationConflictCode = "ALREADY_WORKSPACE_MEMBER";
  return new ApiHttpError(
    409,
    code,
    "User is already a member of this workspace. Role changes must be performed in Team & Clients.",
  );
}

/** Not pending beats expired: a used or withdrawn invitation is 409 whatever its date says. */
function assertAcceptable(invitation: { status: string; expiresAt: Date; email: string }, email: string): void {
  if (invitation.email.trim().toLowerCase() !== email.trim().toLowerCase()) {
    throw new ApiHttpError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
  }
  if (invitation.status !== "pending") throw notPending(invitation.status);
  if (invitation.expiresAt.getTime() <= Date.now()) {
    throw new ApiHttpError(410, "INVITATION_EXPIRED", "Invitation has expired.");
  }
}

/** The member insert lost a race: already a member (23505) or the account is gone (23503). */
function mapMemberInsertError(error: unknown): unknown {
  if (error instanceof ApiHttpError) return error;
  if (isUniqueViolation(error, ["workspace_members_workspace_user_uidx"])) return alreadyMember();
  if (isForeignKeyViolation(error, ["workspace_members_user_id_users_id_fk"])) {
    return new ApiHttpError(401, "UNAUTHORIZED", "Session user is no longer active.");
  }
  return error;
}

export function createInvitationRoutes(deps: InvitationRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  return async (app) => {
    app.get(
      "/api/v1/invitations/:invitationId",
      {
        // A public lookup by secret id or token (A9): 30 per minute per IP.
        config: { rateLimit: { max: 30, timeWindow: 60_000 } },
        schema: {
          params: z.object({ invitationId: z.string().min(1) }),
        },
      },
      async (request) => {
        const found = await findInvitationById(deps.db, request.params.invitationId);
        const [row] = found
          ? await repository
              .systemScope(found.workspaceId, "show invitation to invitee")
              .select({
                id: invitations.id,
                workspaceId: invitations.workspaceId,
                workspaceName: workspaces.name,
                workspaceSlug: workspaces.slug,
                workspaceStatus: workspaces.status,
                email: invitations.email,
                role: invitations.role,
                employmentType: invitations.employmentType,
                clientId: invitations.clientId,
                status: invitations.status,
                expiresAt: invitations.expiresAt,
              })
              .from(invitations)
              .innerJoin(workspaces, eq(invitations.workspaceId, workspaces.id))
              .where(eq(invitations.id, request.params.invitationId))
              .limit(1)
          : [];

        // Only an invitation that can still be accepted is shown (A9 review F).
        // Canceled, accepted, rejected, expired and unknown ids all get the
        // same 404, so the id says nothing about what became of it.
        if (!row || row.status !== "pending" || row.expiresAt.getTime() <= Date.now()) {
          throw new ApiHttpError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
        }

        return {
          invitation: {
            ...row,
            isExpired: false,
          },
        };
      },
    );

    app.post(
      "/api/v1/invitations/:invitationId/accept",
      {
        schema: {
          params: z.object({ invitationId: z.string().min(1) }),
          body: acceptSchema,
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const { invitationId } = request.params;

        const found = await findInvitationById(deps.db, invitationId);
        const repo = found
          ? repository.systemScope(found.workspaceId, "accept invitation")
          : null;
        const [row] = repo
          ? await repo
              .select({
                invitation: invitations,
                workspaceSlug: workspaces.slug,
                workspaceName: workspaces.name,
                workspaceStatus: workspaces.status,
              })
              .from(invitations)
              .innerJoin(workspaces, eq(invitations.workspaceId, workspaces.id))
              .where(eq(invitations.id, invitationId))
              .limit(1)
          : [];

        if (!repo || !row) {
          throw new ApiHttpError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
        }

        const { invitation } = row;
        // Someone else's invitation answers exactly like an unknown id, before any
        // answer about its state: the id says nothing about an invitation that is not theirs.
        if (invitation.email.trim().toLowerCase() !== actor.email.trim().toLowerCase()) {
          throw new ApiHttpError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
        }
        // Anyone holding the invite link can read its email and sign up with it,
        // so a matching address proves nothing until the mailbox is verified.
        if (!actor.emailVerified) {
          throw new ApiHttpError(
            403,
            "EMAIL_UNVERIFIED",
            "Verify your email address before accepting this invitation.",
          );
        }
        if (row.workspaceStatus === "suspended") {
          throw new ApiHttpError(403, "WORKSPACE_SUSPENDED", "Workspace is suspended.");
        }
        if (row.workspaceStatus === "read_only") {
          throw new ApiHttpError(
            403,
            "WORKSPACE_READ_ONLY",
            "Workspace is in read-only mode.",
          );
        }
        // These checks run again under the row lock below; here they only turn
        // away the common case without taking a lock.
        assertAcceptable(invitation, actor.email);

        const ipAddress = getClientIp(request);
        const userAgent = getUserAgent(request);

        const result = await repo
          .transaction(async (tx) => {
            // Lock order (§6.6): the invitation, then the caller's account row, then the
            // member insert. Cancel and a second accept wait here and then see the new status.
            const [locked] = await tx
              .select()
              .from(invitations)
              .where(eq(invitations.id, invitation.id))
              .limit(1)
              .for("update");
            if (!locked) {
              throw new ApiHttpError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
            }
            assertAcceptable(locked, actor.email);

            // Account deletion updates this row, so a deleted account is found here
            // and a deletion that is still running is waited for.
            // `users` is global: it is reached through the invitation row, and only its row is locked.
            const [account] = await tx
              .select({ deletedAt: users.deletedAt })
              .from(invitations)
              .innerJoin(users, eq(users.id, actor.userId))
              .where(eq(invitations.id, locked.id))
              .limit(1)
              .for("share", { of: users });
            if (!account || account.deletedAt !== null) {
              throw new ApiHttpError(401, "UNAUTHORIZED", "Session user is no longer active.");
            }

            // A plain select with no lock on member rows (§6.6): see the rule there.
            const [existingMember] = await tx
              .select({ id: workspaceMembers.id })
              .from(workspaceMembers)
              .where(
                and(
                  eq(workspaceMembers.workspaceId, locked.workspaceId),
                  eq(workspaceMembers.userId, actor.userId),
                ),
              )
              .limit(1);
            if (existingMember) throw alreadyMember();

            const memberId = generateId();
            try {
              await tx.insert(workspaceMembers).values({
                id: memberId,
                workspaceId: locked.workspaceId,
                userId: actor.userId,
                role: locked.role,
                employmentType: locked.employmentType,
                clientId: locked.clientId,
              });
            } catch (error) {
              throw mapMemberInsertError(error);
            }

            if (
              locked.role === "client_reviewer" &&
              locked.clientId &&
              Array.isArray(locked.projectIds) &&
              locked.projectIds.length > 0
            ) {
              // A project may have been deleted since the invitation was sent.
              const remaining = await tx
                .select({ id: projects.id })
                .from(projects)
                .where(and(inArray(projects.id, locked.projectIds), isNull(projects.deletedAt)))
                .orderBy(projects.id);
              for (const { id: projectId } of remaining) {
                await tx
                  .insert(clientProjectAccess)
                  .values({
                    id: generateId(),
                    workspaceId: locked.workspaceId,
                    clientId: locked.clientId,
                    memberId,
                    projectId,
                  })
                  .onConflictDoNothing();
              }
            }

            const flipped = await tx
              .update(invitations)
              .set({ status: "accepted" })
              .where(and(eq(invitations.id, locked.id), eq(invitations.status, "pending")))
              .returning({ id: invitations.id });
            if (flipped.length === 0) {
              throw notPending("accepted");
            }

            // In this transaction: there is no member without it, and none of it without a member.
            const consent = { consentType: "dpdp_processing" as const, ...request.body.consent };
            const consentId = generateId();
            await tx.insert(consentRecords).values({
              id: consentId,
              userId: actor.userId,
              workspaceId: locked.workspaceId,
              ...consent,
              ipAddress,
              userAgent,
            });
            await writeAuditLog(tx, {
              workspaceId: locked.workspaceId,
              actorUserId: actor.userId,
              action: "user.consent_recorded",
              targetType: "consent_record",
              targetId: consentId,
              ipAddress,
              userAgent,
              metadata: consent,
            });

            await tx.insert(auditLogs).values({
              id: generateId(),
              workspaceId: locked.workspaceId,
              actorUserId: actor.userId,
              action: "member.invitation_accepted",
              targetType: "member",
              targetId: memberId,
              ipAddress,
              userAgent,
              metadata: {
                invitationId: locked.id,
                role: locked.role,
                clientId: locked.clientId,
              },
            });

            return { memberId };
          })
          .catch((error: unknown) => {
            // A second line of defence: a unique or foreign-key violation that got
            // past the checks is an answer, never a 500.
            throw mapMemberInsertError(error);
          });

        return {
          accepted: true,
          workspaceId: invitation.workspaceId,
          workspaceSlug: row.workspaceSlug,
          workspaceName: row.workspaceName,
          role: invitation.role,
          memberId: result.memberId,
        };
      },
    );
  };
}
