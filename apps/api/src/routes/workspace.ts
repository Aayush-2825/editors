import {
  assertClientScope,
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
  type SendAuthEmailFn,
} from "@repo/auth";
import {
  and,
  auditLogs,
  clientProjectAccess,
  clients,
  desc,
  eq,
  generateId,
  inArray,
  invitations,
  isNull,
  projects,
  tasks,
  users,
  deliverables as deliverablesTable,
  versions as versionsTable,
  workflowStatuses,
  workspaceMembers,
  workspaces,
  type Database,
  createRepository,
  equalsIgnoreCase,
} from "@repo/db";
import {
  canInviteRole,
  canUpdateMemberRole,
  createClientSchema,
  defaultEmploymentTypeForRole,
  invitationInputSchema,
  roleUpdateSchema,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  buildWorkspaceAppUrl,
  type DomainConfig,
} from "../lib/domain.js";
import { assertInWorkspace } from "../lib/assert-in-workspace.js";
import { ApiHttpError } from "../lib/errors.js";
import { durationMsOf } from "../lib/media-wire.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";

export interface WorkspaceRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  sendEmail: SendAuthEmailFn;
}

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MANAGEMENT_ROLES = ["platform_admin", "agency_owner", "project_manager"] as const;

export function createWorkspaceRoutes(deps: WorkspaceRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  return async (app) => {
    app.get("/api/v1/workspace/current", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx);

      const [workspace] = await repo
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, ctx.workspaceId))
        .limit(1);

      if (!workspace) {
        throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
      }

      return {
        workspace,
        actor: {
          userId: actor.userId,
          email: actor.email,
          name: actor.name,
          isPlatformAdmin: actor.isPlatformAdmin,
          twoFactorEnabled: actor.twoFactorEnabled,
          workspaceId: ctx.workspaceId,
          workspaceSlug: ctx.workspaceSlug,
          workspaceStatus: ctx.workspaceStatus,
          role: ctx.role,
          clientId: ctx.clientId,
        },
        allowedProjectIds: ctx.allowedProjectIds,
      };
    });

    app.get("/api/v1/workspace/portal", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx);
      assertClientScope(ctx, { clientId: ctx.clientId });

      const [workspace] = await repo
        .select({
          id: workspaces.id,
          name: workspaces.name,
          slug: workspaces.slug,
          status: workspaces.status,
        })
        .from(workspaces)
        .where(eq(workspaces.id, ctx.workspaceId))
        .limit(1);

      let boundClient = null;
      if (ctx.clientId) {
        const [clientRow] = await repo
          .select({
            id: clients.id,
            name: clients.name,
            company: clients.company,
          })
          .from(clients)
          .where(
            and(
              eq(clients.id, ctx.clientId),
              eq(clients.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        boundClient = clientRow ?? null;
      }

      const portalProjectFilters = [eq(projects.workspaceId, ctx.workspaceId)];
      if (ctx.clientId) {
        portalProjectFilters.push(eq(projects.clientId, ctx.clientId));
      }
      if (ctx.allowedProjectIds.length > 0) {
        portalProjectFilters.push(
          inArray(projects.id, [...ctx.allowedProjectIds]),
        );
      }

      const portalProjects = ctx.clientId
        ? await repo
            .select({
              id: projects.id,
              name: projects.name,
              status: projects.status,
              dueAt: projects.dueAt,
              updatedAt: projects.updatedAt,
            })
            .from(projects)
            .where(and(...portalProjectFilters))
            .orderBy(desc(projects.updatedAt))
        : [];

      const portalProjectIds = portalProjects.map((p) => p.id);
      const portalDeliverables =
        portalProjectIds.length > 0
          ? await repo
              .select({
                id: tasks.id,
                projectId: tasks.projectId,
                title: tasks.title,
                statusLabel: workflowStatuses.label,
                systemCategory: workflowStatuses.systemCategory,
                statusColor: workflowStatuses.color,
                dueAt: tasks.dueAt,
                updatedAt: tasks.updatedAt,
              })
              .from(tasks)
              .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
              .where(
                and(
                  eq(tasks.workspaceId, ctx.workspaceId),
                  inArray(tasks.projectId, portalProjectIds),
                ),
              )
              .orderBy(desc(tasks.updatedAt))
          : [];

      const portalVideosRaw =
        portalProjectIds.length > 0
          ? await repo
              .select({
                assetId: deliverablesTable.id,
                versionId: versionsTable.id,
                projectId: deliverablesTable.projectId,
                title: deliverablesTable.name,
                folderName: deliverablesTable.folderName,
                versionNumber: versionsTable.versionNumber,
                durationFrames: versionsTable.durationFrames,
                fpsNum: versionsTable.fpsNum,
                fpsDen: versionsTable.fpsDen,
                transcodeStatus: versionsTable.processingStatus,
                updatedAt: versionsTable.updatedAt,
              })
              .from(versionsTable)
              .innerJoin(deliverablesTable, eq(versionsTable.deliverableId, deliverablesTable.id))
              .where(
                and(
                  eq(deliverablesTable.workspaceId, ctx.workspaceId),
                  inArray(deliverablesTable.projectId, portalProjectIds),
                  eq(versionsTable.isClientVisible, true),
                  isNull(deliverablesTable.deletedAt),
                  isNull(versionsTable.deletedAt),
                ),
              )
              .orderBy(desc(versionsTable.versionNumber), desc(versionsTable.updatedAt))
          : [];

      const seenAssetIds = new Set<string>();
      const portalVideos = portalVideosRaw.filter((v) => {
        if (seenAssetIds.has(v.assetId)) return false;
        seenAssetIds.add(v.assetId);
        return true;
      }).map(({ durationFrames, fpsNum, fpsDen, ...video }) => ({
        ...video,
        assetKind: "edit" as const,
        durationMs: durationMsOf({ durationFrames, fpsNum, fpsDen }),
      }));

      return {
        workspace,
        role: ctx.role,
        client: boundClient,
        allowedProjectIds: ctx.allowedProjectIds,
        projects: portalProjects,
        deliverables: portalDeliverables,
        videos: portalVideos,
      };
    });

    app.get("/api/v1/workspace/members", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, MANAGEMENT_ROLES);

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
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .where(eq(workspaceMembers.workspaceId, ctx.workspaceId));

      const accessRows = await repo
        .select({
          memberId: clientProjectAccess.memberId,
          projectId: clientProjectAccess.projectId,
        })
        .from(clientProjectAccess)
        .where(eq(clientProjectAccess.workspaceId, ctx.workspaceId));

      const accessMap = new Map<string, string[]>();
      for (const access of accessRows) {
        const existing = accessMap.get(access.memberId) ?? [];
        existing.push(access.projectId);
        accessMap.set(access.memberId, existing);
      }

      return {
        members: rows.map((row) => ({
          ...row,
          projectIds: accessMap.get(row.id) ?? [],
        })),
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, MANAGEMENT_ROLES);

        const body = request.body;
        if (!canInviteRole(ctx.role, body.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            `Role ${ctx.role} cannot invite ${body.role}.`,
          );
        }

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
                eq(clients.workspaceId, ctx.workspaceId),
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
          .where(eq(workspaces.id, ctx.workspaceId))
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
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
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

        const created = await repo.transaction(async (tx) => {
          await tx
            .update(invitations)
            .set({ status: "canceled" })
            .where(
              and(
                eq(invitations.workspaceId, ctx.workspaceId),
                eq(invitations.email, body.email),
                eq(invitations.status, "pending"),
              ),
            );

          const [inserted] = await tx
            .insert(invitations)
            .values({
              id: invitationId,
              workspaceId: ctx.workspaceId,
              email: body.email,
              role: body.role,
              status: "pending",
              expiresAt,
              inviterId: actor.userId,
              employmentType: body.employmentType,
              clientId: body.clientId ?? null,
              projectIds: body.projectIds ?? [],
            })
            .returning();

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            actorUserId: actor.userId,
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

        const inviteOrigin = buildWorkspaceAppUrl(
          workspace.slug,
          deps.domainConfig,
        );
        const inviteUrl = `${inviteOrigin}/accept-invite?id=${encodeURIComponent(invitationId)}`;
        await deps.sendEmail({
          type: "workspace_invitation",
          to: body.email,
          subject: `You are invited to join ${workspace.name}`,
          url: inviteUrl,
          invitationId,
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          workspaceSlug: workspace.slug,
          inviterName: actor.name,
          role: body.role,
        });

        return reply.status(201).send({ invitation: created });
      },
    );

    app.get("/api/v1/workspace/invitations", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, MANAGEMENT_ROLES);

      const rows = await repo
        .select()
        .from(invitations)
        .where(eq(invitations.workspaceId, ctx.workspaceId))
        .orderBy(desc(invitations.createdAt));

      return { invitations: rows };
    });

    app.delete(
      "/api/v1/workspace/invitations/:invitationId",
      {
        schema: {
          params: z.object({ invitationId: z.string().min(1) }),
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, MANAGEMENT_ROLES);

        const [existing] = await repo
          .select()
          .from(invitations)
          .where(
            and(
              eq(invitations.id, request.params.invitationId),
              eq(invitations.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
        }

        const [updated] = await repo
          .update(invitations)
          .set({ status: "canceled" })
          .where(
            and(
              eq(invitations.id, existing.id),
              eq(invitations.workspaceId, ctx.workspaceId),
            ),
          )
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "member.invitation_canceled",
          targetType: "invitation",
          targetId: existing.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            email: existing.email,
            previousStatus: existing.status,
          },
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, MANAGEMENT_ROLES);

        const { memberId } = request.params;
        const body = request.body;

        const [target] = await repo
          .select()
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.id, memberId),
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!target) {
          throw new ApiHttpError(404, "MEMBER_NOT_FOUND", "Member not found.");
        }

        if (
          !canUpdateMemberRole(
            ctx.role,
            target.role,
            body.role,
            ctx.isPlatformAdmin,
          )
        ) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            `Role ${ctx.role} cannot change ${target.role} to ${body.role}.`,
          );
        }

        if (target.role === "agency_owner" && body.role !== "agency_owner") {
          const owners = await repo
            .select({ id: workspaceMembers.id })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, ctx.workspaceId),
                eq(workspaceMembers.role, "agency_owner"),
              ),
            );
          if (owners.length <= 1) {
            throw new ApiHttpError(
              409,
              "LAST_OWNER_PROTECTED",
              "Cannot demote the last agency_owner of a workspace.",
            );
          }
        }

        if (body.role === "client_reviewer" && body.clientId) {
          const [clientRow] = await repo
            .select({ id: clients.id })
            .from(clients)
            .where(
              and(
                eq(clients.id, body.clientId),
                eq(clients.workspaceId, ctx.workspaceId),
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

        const updated = await repo.transaction(async (tx) => {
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
                eq(workspaceMembers.workspaceId, ctx.workspaceId),
              ),
            )
            .returning();

          if (body.role !== "client_reviewer" || body.projectIds !== undefined) {
            await tx
              .delete(clientProjectAccess)
              .where(
                and(
                  eq(clientProjectAccess.workspaceId, ctx.workspaceId),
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
                  workspaceId: ctx.workspaceId,
                  clientId: nextClientId,
                  memberId: target.id,
                  projectId,
                })
                .onConflictDoNothing();
            }
          }

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            actorUserId: actor.userId,
            action: "member.role_updated",
            targetType: "member",
            targetId: target.id,
            ipAddress,
            userAgent,
            metadata: {
              previousRole: target.role,
              nextRole: body.role,
              clientId: nextClientId,
            },
          });

          return member;
        });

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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, MANAGEMENT_ROLES);

        const [target] = await repo
          .select()
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.id, request.params.memberId),
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!target) {
          throw new ApiHttpError(404, "MEMBER_NOT_FOUND", "Member not found.");
        }

        if (
          !canUpdateMemberRole(
            ctx.role,
            target.role,
            target.role,
            ctx.isPlatformAdmin,
          )
        ) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            `Role ${ctx.role} cannot remove a ${target.role}.`,
          );
        }

        if (target.role === "agency_owner") {
          const owners = await repo
            .select({ id: workspaceMembers.id })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, ctx.workspaceId),
                eq(workspaceMembers.role, "agency_owner"),
              ),
            );
          if (owners.length <= 1) {
            throw new ApiHttpError(
              409,
              "LAST_OWNER_PROTECTED",
              "Cannot remove the last agency_owner of a workspace.",
            );
          }
        }

        const [targetUser] = await repo
          .select({ email: users.email })
          .from(workspaceMembers)
          .innerJoin(users, eq(users.id, workspaceMembers.userId))
          .where(eq(workspaceMembers.id, target.id))
          .limit(1);

        await repo.transaction(async (tx) => {
          await tx
            .delete(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.id, target.id),
                eq(workspaceMembers.workspaceId, ctx.workspaceId),
              ),
            );

          if (targetUser?.email) {
            await tx
              .update(invitations)
              .set({ status: "canceled" })
              .where(
                and(
                  eq(invitations.workspaceId, ctx.workspaceId),
                  equalsIgnoreCase(invitations.email, targetUser.email),
                  eq(invitations.status, "pending"),
                ),
              );
          }

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            actorUserId: actor.userId,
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
        });

        return { removed: true, memberId: target.id };
      },
    );

    app.get("/api/v1/workspace/clients", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, MANAGEMENT_ROLES);

      const rows = await repo
        .select()
        .from(clients)
        .where(eq(clients.workspaceId, ctx.workspaceId))
        .orderBy(desc(clients.createdAt));

      return { clients: rows };
    });

    app.post(
      "/api/v1/workspace/clients",
      {
        schema: {
          body: createClientSchema,
        },
      },
      async (request, reply) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, MANAGEMENT_ROLES);

        const clientId = generateId();
        const [created] = await repo
          .insert(clients)
          .values({
            id: clientId,
            workspaceId: ctx.workspaceId,
            name: request.body.name,
            company: request.body.company ?? null,
            contactEmail: request.body.contactEmail ?? null,
          })
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "client.created",
          targetType: "client",
          targetId: clientId,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            name: request.body.name,
          },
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, MANAGEMENT_ROLES);

        const [target] = await repo
          .select()
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.id, request.params.memberId),
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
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

        await repo.transaction(async (tx) => {
          await tx
            .delete(clientProjectAccess)
            .where(
              and(
                eq(clientProjectAccess.workspaceId, ctx.workspaceId),
                eq(clientProjectAccess.memberId, target.id),
              ),
            );

          for (const projectId of uniqueProjectIds) {
            await tx
              .insert(clientProjectAccess)
              .values({
                id: generateId(),
                workspaceId: ctx.workspaceId,
                clientId,
                memberId: target.id,
                projectId,
              })
              .onConflictDoNothing();
          }

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            actorUserId: actor.userId,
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
        });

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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx, MANAGEMENT_ROLES);

        const rows = await repo
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.workspaceId, ctx.workspaceId))
          .orderBy(desc(auditLogs.createdAt))
          .limit(request.query.limit)
          .offset(request.query.offset);

        return { auditLogs: rows };
      },
    );
  };
}
