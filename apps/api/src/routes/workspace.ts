import {
  type AppAuth,
  type SendAuthEmailFn,
} from "@repo/auth";
import { actorUserId, authorize, clientDeliverableCondition, toClientView, toPerm } from "@repo/authz";
import {
  and,
  count,
  auditLogs,
  clientProjectAccess,
  clients,
  desc,
  eq,
  generateId,
  inArray,
  invitations,
  isNull,
  keyset,
  or,
  projects,
  users,
  deliverables as deliverablesTable,
  versions as versionsTable,
  workspaceMembers,
  workspaces,
  type Database,
  equalsIgnoreCase,
} from "@repo/db";
import {
  createClientSchema,
  defaultEmploymentTypeForRole,
  pageQuerySchema,
  invitationInputSchema,
  roleUpdateSchema,
} from "@repo/shared";
import type { StorageClient } from "@repo/storage";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { z } from "zod";
import {
  buildWorkspaceAppUrl,
  type DomainConfig,
} from "../lib/domain.js";
import { assertInWorkspace } from "../lib/assert-in-workspace.js";
import { lockMemberRows, lockOwnersAndTarget } from "../commands/member-locks.js";
import { AccessChanges, currentEpoch } from "../commands/access-changes.js";
import { reviewSeats } from "../commands/reviews.js";
import type { InvitationConflictCode } from "@repo/shared";
import { ApiHttpError, isUniqueViolation } from "../lib/errors.js";
import { externalMedia } from "../lib/external-media.js";
import {
  getClientIp,
  getUserAgent,
} from "../middleware/auth-tenant.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface WorkspaceRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  sendEmail: SendAuthEmailFn;
  storage?: StorageClient;
  redis?: Redis;
}

/** The partial unique index of migration 0019: one pending invitation per address. */
const PENDING_INVITATION_INDEX = "invitations_pending_workspace_email_uidx";
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Giving one of these needs `grant_privileged_role` as well (§5.6). */
const PRIVILEGED_ROLES: ReadonlySet<string> = new Set(["agency_owner", "project_manager"]);

export function createWorkspaceRoutes(deps: WorkspaceRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/workspace/current", async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const ref = { kind: "workspace", id: repo.workspaceId } as const;
      const policy = await authz.authorize(ref, "view");
      // The response also describes the signed-in account and its tenant.
      const { user, tenant: ctx } = authz.signedIn!;

      const [workspace] = await repo
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, repo.workspaceId))
        .limit(1);

      if (!workspace) {
        throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
      }

      // The plan, the setup fee and why it is locked are billing (B7-PLAN §3): the owner's only.
      const { planConfig, setupFeeStatus, lockSource, ...shared } = workspace;
      const billing = authorize(policy, ref, "view_billing").allow ? { planConfig, setupFeeStatus, lockSource } : {};

      return {
        workspace: { ...shared, ...billing },
        actor: {
          userId: user.userId,
          email: user.email,
          name: user.name,
          isPlatformAdmin: ctx.isPlatformAdmin,
          twoFactorEnabled: user.twoFactorEnabled,
          workspaceId: ctx.workspaceId,
          workspaceSlug: ctx.workspaceSlug,
          workspaceStatus: ctx.workspaceStatus,
          role: ctx.role,
          clientId: ctx.clientId,
        },
        allowedProjectIds: ctx.allowedProjectIds,
        _perm: toPerm(authz.allowedActions(policy, ref)),
      };
    });

    app.get("/api/v1/workspace/portal", { schema: { querystring: pageQuerySchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo, actor } = authz;
      const scope = await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "view");

      const [workspace] = await repo
        .select({
          id: workspaces.id,
          name: workspaces.name,
          slug: workspaces.slug,
          status: workspaces.status,
        })
        .from(workspaces)
        .where(eq(workspaces.id, repo.workspaceId))
        .limit(1);

      // The portal is the client's view; staff have their own pages.
      if (actor.kind !== "client") {
        return { workspace, client: null, projects: [], deliverables: [], versions: [], nextCursor: null };
      }

      const [client] = await repo
        .select({ id: clients.id, name: clients.name, company: clients.company })
        .from(clients)
        .where(eq(clients.id, actor.clientId))
        .limit(1);

      // Candidates only: the projections drop every project without a grant.
      const candidates = await repo
        .select({ id: projects.id })
        .from(projects)
        .where(or(eq(projects.clientId, actor.clientId), isNull(projects.clientId)))
        .orderBy(desc(projects.updatedAt));
      const projectIds = candidates.map((p) => p.id);

      // Projects are whole (B2 Q10); their videos are paged, most recently updated first.
      const keys = keyset({
        list: "portal",
        sortBy: deliverablesTable.updatedAt,
        id: deliverablesTable.id,
        direction: "desc",
        ...request.query,
      });
      const rows = await repo
        .select({ id: deliverablesTable.id, cursorKey: keys.key })
        .from(deliverablesTable)
        .where(and(isNull(deliverablesTable.deletedAt), clientDeliverableCondition(scope), keys.after))
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.id);
      const deliverableIds = items.map((row) => row.id);
      const shared = await repo
        .select({ versionId: versionsTable.id })
        .from(versionsTable)
        .where(
          and(
            inArray(versionsTable.deliverableId, deliverableIds),
            eq(versionsTable.isClientVisible, true),
            isNull(versionsTable.deletedAt),
          ),
        )
        .orderBy(desc(versionsTable.updatedAt));

      const media = await externalMedia(
        authz,
        {
          projectIds,
          deliverableIds,
          versionIds: shared.map((row) => row.versionId),
        },
        deps.storage,
      );
      const current = new Set(media.deliverables.map((d) => d.currentVersion?.id));

      return {
        workspace,
        client: client ?? null,
        projects: projectIds
          .map((id) => toClientView.project(media.policy, media.data, id))
          .filter((project) => project !== null),
        deliverables: media.deliverables,
        versions: media.versions.filter((v) => current.has(v.id)),
        nextCursor,
      };
    });

    app.get("/api/v1/workspace/members", { schema: { querystring: pageQuerySchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const workspaceId = repo.workspaceId;
      await authz.authorize({ kind: "workspace", id: workspaceId }, "view_team");

      const keys = keyset({
        list: "members",
        sortBy: workspaceMembers.createdAt,
        id: workspaceMembers.id,
        direction: "asc",
        ...request.query,
      });
      const rows = await repo
        .select({
          id: workspaceMembers.id,
          workspaceId: workspaceMembers.workspaceId,
          userId: workspaceMembers.userId,
          role: workspaceMembers.role,
          employmentType: workspaceMembers.employmentType,
          clientId: workspaceMembers.clientId,
          createdAt: workspaceMembers.createdAt,
          name: users.name,
          email: users.email,
          twoFactorEnabled: users.twoFactorEnabled,
          cursorKey: keys.key,
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), keys.after))
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.id);

      const accessRows = await repo
        .select({
          memberId: clientProjectAccess.memberId,
          projectId: clientProjectAccess.projectId,
        })
        .from(clientProjectAccess)
        .where(
          and(
            eq(clientProjectAccess.workspaceId, workspaceId),
            inArray(clientProjectAccess.memberId, items.map((row) => row.id)),
          ),
        );

      const accessMap = new Map<string, string[]>();
      for (const access of accessRows) {
        const existing = accessMap.get(access.memberId) ?? [];
        existing.push(access.projectId);
        accessMap.set(access.memberId, existing);
      }

      return {
        members: items.map((row) => ({
          ...row,
          projectIds: accessMap.get(row.id) ?? [],
        })),
        nextCursor,
      };
    });

    app.post(
      "/api/v1/workspace/invitations",
      {
        schema: {
          body: invitationInputSchema,
        },
      },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const ref = { kind: "workspace", id: workspaceId } as const;
        const policy = await authz.authorize(ref, "manage_team");
        const body = request.body;
        if (PRIVILEGED_ROLES.has(body.role)) authz.assert(policy, ref, "grant_privileged_role");
        const userId = actorUserId(authz.actor)!;

        if (body.role === "client_reviewer") {
          if (!body.clientId) {
            throw new ApiHttpError(
              400,
              "CLIENT_ID_REQUIRED",
              "clientId is required for client_reviewer invitations.",
            );
          }

          const [clientRow] = await repo
            .select({ id: clients.id })
            .from(clients)
            .where(
              and(
                eq(clients.id, body.clientId),
                eq(clients.workspaceId, workspaceId),
              ),
            )
            .limit(1);

          if (!clientRow) {
            throw new ApiHttpError(
              404,
              "CLIENT_NOT_FOUND",
              "Client does not exist in this workspace.",
            );
          }
        }

        const [workspace] = await repo
          .select({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);

        if (!workspace) {
          throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
        }

        const [existingMember] = await repo
          .select({ id: workspaceMembers.id })
          .from(workspaceMembers)
          .innerJoin(users, eq(workspaceMembers.userId, users.id))
          .where(
            and(
              eq(workspaceMembers.workspaceId, workspaceId),
              equalsIgnoreCase(users.email, body.email),
            ),
          )
          .limit(1);

        if (existingMember) {
          throw new ApiHttpError(
            409,
            "ALREADY_WORKSPACE_MEMBER",
            "User is already a member of this workspace. Manage role changes in Team & Clients.",
          );
        }

        const invitationId = generateId();
        const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
        const ipAddress = getClientIp(request);
        const userAgent = getUserAgent(request);

        // One pending invitation per address (migration 0019): cancel the old one, insert the new
        // one. A parallel send that commits between the two makes the insert fail on the index;
        // the transaction is rolled back and tried once more, which then cancels that send's row.
        const sendOnce = () => repo.transaction(async (tx) => {
          await tx
            .update(invitations)
            .set({ status: "canceled" })
            .where(
              and(
                eq(invitations.workspaceId, workspaceId),
                equalsIgnoreCase(invitations.email, body.email),
                eq(invitations.status, "pending"),
              ),
            );

          const [inserted] = await tx
            .insert(invitations)
            .values({
              id: invitationId,
              workspaceId: workspaceId,
              email: body.email,
              role: body.role,
              status: "pending",
              expiresAt,
              inviterId: userId,
              employmentType: body.employmentType,
              clientId: body.clientId ?? null,
              projectIds: body.projectIds ?? [],
            })
            .returning();

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            actorUserId: userId,
            action: "member.invited",
            targetType: "invitation",
            targetId: invitationId,
            ipAddress,
            userAgent,
            metadata: {
              email: body.email,
              role: body.role,
              clientId: body.clientId ?? null,
              projectIds: body.projectIds ?? [],
            },
          });

          return inserted;
        });
        let created: Awaited<ReturnType<typeof sendOnce>>;
        try {
          created = await sendOnce();
        } catch (error) {
          if (!isUniqueViolation(error, [PENDING_INVITATION_INDEX])) throw error;
          try {
            created = await sendOnce();
          } catch (retryError) {
            if (!isUniqueViolation(retryError, [PENDING_INVITATION_INDEX])) throw retryError;
            const conflict: InvitationConflictCode = "INVITATION_SEND_CONFLICT";
            throw new ApiHttpError(
              409,
              conflict,
              "Another invitation for this address was sent at the same time. Try again.",
            );
          }
        }

        const inviteOrigin = buildWorkspaceAppUrl(
          workspace.slug,
          deps.domainConfig,
        );
        const inviteUrl = `${inviteOrigin}/accept-invite?id=${encodeURIComponent(invitationId)}`;
        const [author] = await repo
          .select({ name: users.name })
          .from(workspaceMembers)
          .innerJoin(users, eq(workspaceMembers.userId, users.id))
          .where(eq(workspaceMembers.userId, userId))
          .limit(1);
        await deps.sendEmail({
          type: "workspace_invitation",
          to: body.email,
          subject: `You are invited to join ${workspace.name}`,
          url: inviteUrl,
          invitationId,
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          workspaceSlug: workspace.slug,
          inviterName: author?.name ?? "A teammate",
          role: body.role,
        });

        return reply.status(201).send({ invitation: created });
      },
    );

    app.get("/api/v1/workspace/invitations", { schema: { querystring: pageQuerySchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const ref = { kind: "workspace", id: repo.workspaceId } as const;
      const policy = await authz.authorize(ref, "view_team");

      const keys = keyset({
        list: "invitations",
        sortBy: invitations.createdAt,
        id: invitations.id,
        direction: "desc",
        ...request.query,
      });
      const rows = await repo
        .select({ invitation: invitations, cursorKey: keys.key })
        .from(invitations)
        .where(and(eq(invitations.workspaceId, repo.workspaceId), keys.after))
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.invitation.id);

      return {
        invitations: items.map((row) => row.invitation),
        nextCursor,
        _perm: toPerm(authz.allowedActions(policy, ref)),
      };
    });

    app.delete(
      "/api/v1/workspace/invitations/:invitationId",
      {
        schema: {
          params: z.object({ invitationId: z.string().min(1) }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const ref = { kind: "workspace", id: workspaceId } as const;
        const policy = await authz.authorize(ref, "manage_team");

        const [existing] = await repo
          .select()
          .from(invitations)
          .where(
            and(
              eq(invitations.id, request.params.invitationId),
              eq(invitations.workspaceId, workspaceId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
        }
        // Cancelling takes what sending that invitation would (§5.6).
        if (PRIVILEGED_ROLES.has(existing.role)) authz.assert(policy, ref, "grant_privileged_role");

        const updated = await repo.transaction(async (tx) => {
          // Only a pending invitation can be withdrawn. The update waits for an accept that holds
          // the row, then finds it accepted: 409, no audit row, nothing rewritten (§6.6).
          const [canceled] = await tx
            .update(invitations)
            .set({ status: "canceled" })
            .where(
              and(
                eq(invitations.id, existing.id),
                eq(invitations.workspaceId, workspaceId),
                eq(invitations.status, "pending"),
              ),
            )
            .returning();
          if (!canceled) {
            throw new ApiHttpError(
              409,
              "INVITATION_NOT_PENDING",
              "Only a pending invitation can be canceled.",
            );
          }

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            actorUserId: actorUserId(authz.actor),
            action: "member.invitation_canceled",
            targetType: "invitation",
            targetId: existing.id,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
            metadata: {
              email: existing.email,
              previousStatus: "pending",
            },
          });

          return canceled;
        });

        return { invitation: updated };
      },
    );

    app.patch(
      "/api/v1/workspace/members/:memberId/role",
      {
        schema: {
          params: z.object({ memberId: z.string().min(1) }),
          body: roleUpdateSchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const { memberId } = request.params;
        const body = request.body;
        const policy = await authz.authorize({ kind: "member", id: memberId }, "update_member");
        if (PRIVILEGED_ROLES.has(body.role)) {
          const workspaceRef = { kind: "workspace", id: workspaceId } as const;
          authz.assert(policy, workspaceRef, "grant_privileged_role");
        }

        const [target] = await repo
          .select()
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.id, memberId),
              eq(workspaceMembers.workspaceId, workspaceId),
            ),
          )
          .limit(1);

        if (!target) {
          throw new ApiHttpError(404, "MEMBER_NOT_FOUND", "Member not found.");
        }

        if (body.role === "client_reviewer" && body.clientId) {
          const [clientRow] = await repo
            .select({ id: clients.id })
            .from(clients)
            .where(
              and(
                eq(clients.id, body.clientId),
                eq(clients.workspaceId, workspaceId),
              ),
            )
            .limit(1);
          if (!clientRow) {
            throw new ApiHttpError(
              404,
              "CLIENT_NOT_FOUND",
              "Client does not exist in this workspace.",
            );
          }
        }

        const nextEmploymentType =
          body.employmentType ?? defaultEmploymentTypeForRole(body.role);
        const nextClientId =
          body.role === "client_reviewer" ? (body.clientId ?? null) : null;

        const ipAddress = getClientIp(request);
        const userAgent = getUserAgent(request);

        const access = new AccessChanges();
        const updated = await repo.transaction(async (tx) => {
          // Lock order (§6.6): the target and every owner, then re-count under the locks.
          const { target: locked, owners } = await lockOwnersAndTarget(tx, target.id);
          if (!locked) throw new ApiHttpError(404, "MEMBER_NOT_FOUND", "Member not found.");
          if (locked.role === "agency_owner" && body.role !== "agency_owner" && owners.length <= 1) {
            throw new ApiHttpError(409, "LAST_OWNER_PROTECTED", "Cannot demote the last agency_owner of a workspace.");
          }
          const [member] = await tx
            .update(workspaceMembers)
            .set({
              role: body.role,
              employmentType: nextEmploymentType,
              clientId: nextClientId,
            })
            .where(
              and(
                eq(workspaceMembers.id, target.id),
                eq(workspaceMembers.workspaceId, workspaceId),
              ),
            )
            .returning();

          if (body.role !== "client_reviewer" || body.projectIds !== undefined) {
            await tx
              .delete(clientProjectAccess)
              .where(
                and(
                  eq(clientProjectAccess.workspaceId, workspaceId),
                  eq(clientProjectAccess.memberId, target.id),
                ),
              );
          }

          if (
            body.role === "client_reviewer" &&
            nextClientId &&
            body.projectIds &&
            body.projectIds.length > 0
          ) {
            await assertInWorkspace(tx, "project", body.projectIds);
            for (const projectId of body.projectIds) {
              await tx
                .insert(clientProjectAccess)
                .values({
                  id: generateId(),
                  workspaceId: workspaceId,
                  clientId: nextClientId,
                  memberId: target.id,
                  projectId,
                })
                .onConflictDoNothing();
            }
          }

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            actorUserId: actorUserId(authz.actor),
            action: "member.role_updated",
            targetType: "member",
            targetId: target.id,
            ipAddress,
            userAgent,
            metadata: {
              previousRole: locked.role,
              nextRole: body.role,
              clientId: nextClientId,
            },
          });

          // Seats on open review requests follow the new access (§5.8).
          await reviewSeats.reconcile(tx, {
            userIds: [target.userId],
            cause: "role_changed",
            audit: { actorUserId: actorUserId(authz.actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
          });

          await access.record(tx, {
            memberId: target.id,
            userId: target.userId,
            change: "role_changed",
            epoch: await currentEpoch(tx, target.id),
            actorUserId: actorUserId(authz.actor),
          });

          return member;
        });
        await access.publish(deps.redis);

        return { member: updated };
      },
    );

    app.delete(
      "/api/v1/workspace/members/:memberId",
      {
        schema: {
          params: z.object({ memberId: z.string().min(1) }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        await authz.authorize({ kind: "member", id: request.params.memberId }, "remove_member");

        const [target] = await repo
          .select()
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.id, request.params.memberId),
              eq(workspaceMembers.workspaceId, workspaceId),
            ),
          )
          .limit(1);

        if (!target) {
          throw new ApiHttpError(404, "MEMBER_NOT_FOUND", "Member not found.");
        }

        const [targetUser] = await repo
          .select({ email: users.email })
          .from(workspaceMembers)
          .innerJoin(users, eq(users.id, workspaceMembers.userId))
          .where(eq(workspaceMembers.id, target.id))
          .limit(1);

        const access = new AccessChanges();
        await repo.transaction(async (tx) => {
          // Lock order (§6.6): the target and every owner, then re-count under the locks.
          const { target: locked, owners } = await lockOwnersAndTarget(tx, target.id);
          if (!locked) throw new ApiHttpError(404, "MEMBER_NOT_FOUND", "Member not found.");
          if (locked.role === "agency_owner" && owners.length <= 1) {
            throw new ApiHttpError(409, "LAST_OWNER_PROTECTED", "Cannot remove the last agency_owner of a workspace.");
          }
          await tx
            .delete(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.id, target.id),
                eq(workspaceMembers.workspaceId, workspaceId),
              ),
            );

          if (targetUser?.email) {
            await tx
              .update(invitations)
              .set({ status: "canceled" })
              .where(
                and(
                  eq(invitations.workspaceId, workspaceId),
                  equalsIgnoreCase(invitations.email, targetUser.email),
                  eq(invitations.status, "pending"),
                ),
              );
          }

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            actorUserId: actorUserId(authz.actor),
            action: "member.removed",
            targetType: "member",
            targetId: target.id,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
            metadata: {
              removedUserId: target.userId,
              removedRole: target.role,
            },
          });

          await reviewSeats.reconcile(tx, {
            userIds: [target.userId],
            cause: "member_removed",
            audit: { actorUserId: actorUserId(authz.actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
          });

          // The member row is gone; the aggregate seq continues from the last epoch.
          await access.record(tx, {
            memberId: target.id,
            userId: target.userId,
            change: "removed",
            epoch: locked.permissionEpoch + 1,
            actorUserId: actorUserId(authz.actor),
          });
        });
        await access.publish(deps.redis);

        return { removed: true, memberId: target.id };
      },
    );

    app.get("/api/v1/workspace/clients", { schema: { querystring: pageQuerySchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const workspaceId = repo.workspaceId;
      await authz.authorize({ kind: "workspace", id: workspaceId }, "view_team");

      const keys = keyset({
        list: "clients",
        sortBy: clients.createdAt,
        id: clients.id,
        direction: "desc",
        ...request.query,
      });
      const rows = await repo
        .select({ client: clients, cursorKey: keys.key })
        .from(clients)
        .where(and(eq(clients.workspaceId, workspaceId), keys.after))
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.client.id);
      const contacts = await repo
        .select({ clientId: workspaceMembers.clientId, total: count() })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.role, "client_reviewer"),
            inArray(workspaceMembers.clientId, items.map((row) => row.client.id)),
          ),
        )
        .groupBy(workspaceMembers.clientId);
      const contactCounts = new Map(contacts.map((row) => [row.clientId, row.total]));

      return {
        clients: items.map(({ client }) => ({ ...client, contactCount: contactCounts.get(client.id) ?? 0 })),
        nextCursor,
      };
    });

    app.post(
      "/api/v1/workspace/clients",
      {
        schema: {
          body: createClientSchema,
        },
      },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        await authz.authorize({ kind: "workspace", id: workspaceId }, "manage_team");

        const clientId = generateId();
        const created = await repo.transaction(async (tx) => {
          const [client] = await tx
            .insert(clients)
            .values({
              id: clientId,
              workspaceId: workspaceId,
              name: request.body.name,
              company: request.body.company ?? null,
              contactEmail: request.body.contactEmail ?? null,
            })
            .returning();

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            actorUserId: actorUserId(authz.actor),
            action: "client.created",
            targetType: "client",
            targetId: clientId,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
            metadata: {
              name: request.body.name,
            },
          });

          return client;
        });

        return reply.status(201).send({ client: created });
      },
    );

    app.put(
      "/api/v1/workspace/members/:memberId/client-access",
      {
        schema: {
          params: z.object({ memberId: z.string().min(1) }),
          body: z.object({
            projectIds: z.array(z.string().trim().min(1)),
          }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        await authz.authorize({ kind: "workspace", id: workspaceId }, "manage_team");

        const [target] = await repo
          .select()
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.id, request.params.memberId),
              eq(workspaceMembers.workspaceId, workspaceId),
            ),
          )
          .limit(1);

        if (!target) {
          throw new ApiHttpError(404, "MEMBER_NOT_FOUND", "Member not found.");
        }

        if (target.role !== "client_reviewer" || !target.clientId) {
          throw new ApiHttpError(
            400,
            "NOT_CLIENT_REVIEWER",
            "Client project access can only be configured for a client_reviewer bound to a client.",
          );
        }

        const uniqueProjectIds = Array.from(new Set(request.body.projectIds));
        const clientId = target.clientId;
        const ipAddress = getClientIp(request);
        const userAgent = getUserAgent(request);

        await assertInWorkspace(repo, "project", uniqueProjectIds);

        const access = new AccessChanges();
        await repo.transaction(async (tx) => {
          // Lock order (§6.6): the member row before any grant is deleted.
          const [locked] = await lockMemberRows(tx, [target.id]);
          if (!locked || locked.role !== "client_reviewer" || locked.clientId !== clientId) {
            throw new ApiHttpError(
              409,
              "MEMBER_CHANGED",
              "This member changed while you were editing. Reload and try again.",
            );
          }
          const before = await tx
            .select({ projectId: clientProjectAccess.projectId })
            .from(clientProjectAccess)
            .where(eq(clientProjectAccess.memberId, target.id));
          await tx
            .delete(clientProjectAccess)
            .where(
              and(
                eq(clientProjectAccess.workspaceId, workspaceId),
                eq(clientProjectAccess.memberId, target.id),
              ),
            );

          for (const projectId of uniqueProjectIds) {
            await tx
              .insert(clientProjectAccess)
              .values({
                id: generateId(),
                workspaceId: workspaceId,
                clientId,
                memberId: target.id,
                projectId,
              })
              .onConflictDoNothing();
          }

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            actorUserId: actorUserId(authz.actor),
            action: "member.client_access_updated",
            targetType: "member",
            targetId: target.id,
            ipAddress,
            userAgent,
            metadata: {
              clientId,
              projectIds: uniqueProjectIds,
            },
          });

          await reviewSeats.reconcile(tx, {
            userIds: [target.userId],
            cause: "grant_removed",
            audit: { actorUserId: actorUserId(authz.actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
          });

          const kept = new Set(uniqueProjectIds);
          const removedProjectIds = before.map((row) => row.projectId).filter((id) => !kept.has(id));
          if (removedProjectIds.length > 0) {
            await access.record(tx, {
              memberId: target.id,
              userId: target.userId,
              change: "grant_removed",
              projectIds: removedProjectIds,
              epoch: await currentEpoch(tx, target.id),
              actorUserId: actorUserId(authz.actor),
            });
          }
        });
        await access.publish(deps.redis);

        return { memberId: target.id, clientId, projectIds: uniqueProjectIds };
      },
    );

    app.get(
      "/api/v1/workspace/audit-logs",
      {
        schema: {
          querystring: z.object({
            limit: z.coerce.number().int().min(1).max(100).default(50),
            offset: z.coerce.number().int().min(0).default(0),
          }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        await authz.authorize({ kind: "workspace", id: workspaceId }, "view_team");

        const rows = await repo
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.workspaceId, workspaceId))
          .orderBy(desc(auditLogs.createdAt))
          .limit(request.query.limit)
          .offset(request.query.offset);

        return { auditLogs: rows };
      },
    );
  };
}
