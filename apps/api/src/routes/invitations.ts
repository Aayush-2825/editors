import type { AppAuth } from "@repo/auth";
import {
  and,
  auditLogs,
  clientProjectAccess,
  eq,
  generateId,
  invitations,
  workspaceMembers,
  workspaces,
  type Database,
  createRepository,
  inArray,
  projects,
  equalsIgnoreCase,
  not,
} from "@repo/db";
import { findInvitationById } from "@repo/db/lookups";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ApiHttpError } from "../lib/errors.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
} from "../middleware/auth-tenant.js";

export interface InvitationRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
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
        if (invitation.status !== "pending") {
          throw new ApiHttpError(
            409,
            "INVITATION_NOT_PENDING",
            `Invitation is already ${invitation.status}.`,
          );
        }
        if (invitation.expiresAt.getTime() <= Date.now()) {
          throw new ApiHttpError(410, "INVITATION_EXPIRED", "Invitation has expired.");
        }
        if (invitation.email.trim().toLowerCase() !== actor.email.trim().toLowerCase()) {
          throw new ApiHttpError(
            403,
            "INVITATION_EMAIL_MISMATCH",
            "Signed-in account email does not match this invitation.",
          );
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

        const ipAddress = getClientIp(request);
        const userAgent = getUserAgent(request);

        const result = await repo.transaction(async (tx) => {
          const [existingMember] = await tx
            .select()
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, invitation.workspaceId),
                eq(workspaceMembers.userId, actor.userId),
              ),
            )
            .limit(1);

          if (existingMember) {
            throw new ApiHttpError(
              409,
              "ALREADY_WORKSPACE_MEMBER",
              "User is already a member of this workspace. Role changes must be performed in Team & Clients.",
            );
          }

          const memberId = generateId();
          await tx.insert(workspaceMembers).values({
            id: memberId,
            workspaceId: invitation.workspaceId,
            userId: actor.userId,
            role: invitation.role,
            employmentType: invitation.employmentType,
            clientId: invitation.clientId,
          });

          if (
            invitation.role === "client_reviewer" &&
            invitation.clientId &&
            Array.isArray(invitation.projectIds) &&
            invitation.projectIds.length > 0
          ) {
            // A project may have been deleted since the invitation was sent.
            const remaining = await tx
              .select({ id: projects.id })
              .from(projects)
              .where(inArray(projects.id, invitation.projectIds));
            for (const { id: projectId } of remaining) {
              await tx
                .insert(clientProjectAccess)
                .values({
                  id: generateId(),
                  workspaceId: invitation.workspaceId,
                  clientId: invitation.clientId,
                  memberId,
                  projectId,
                })
                .onConflictDoNothing();
            }
          }

          await tx
            .update(invitations)
            .set({ status: "accepted" })
            .where(eq(invitations.id, invitation.id));

          await tx
            .update(invitations)
            .set({ status: "canceled" })
            .where(
              and(
                eq(invitations.workspaceId, invitation.workspaceId),
                equalsIgnoreCase(invitations.email, invitation.email),
                eq(invitations.status, "pending"),
                not(eq(invitations.id, invitation.id)),
              ),
            );

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: invitation.workspaceId,
            actorUserId: actor.userId,
            action: "member.invitation_accepted",
            targetType: "member",
            targetId: memberId,
            ipAddress,
            userAgent,
            metadata: {
              invitationId: invitation.id,
              role: invitation.role,
              clientId: invitation.clientId,
            },
          });

          return { memberId };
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
