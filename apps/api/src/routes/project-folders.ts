import {
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  asc,
  auditLogs,
  clientProjectAccess,
  eq,
  generateId,
  isNull,
  projectFolders,
  projectMemberAssignments,
  projects,
  users,
  deliverables,
  versions,
  workspaceMembers,
  createRepository,
  type Database,
} from "@repo/db";
import {
  assignProjectMemberSchema,
  canManageProjectsAndWorkflow,
  canMutateTasks,
  createProjectFolderSchema,
  INTERNAL_TENANT_ROLES,
  updateProjectClientAccessSchema,
  updateVideoAssetSchema,
  type WorkspaceRole,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { toAssetWire } from "../lib/media-wire.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";

export interface ProjectFolderRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const INTERNAL_OR_PLATFORM_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

export function createProjectFolderRoutes(
  deps: ProjectFolderRoutesDeps,
): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  return async (app) => {
    app.get(
      "/api/v1/workspace/projects/:projectId/folders",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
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
        requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

        const [project] = await repo
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.id, request.params.projectId))
          .limit(1);
        if (!project) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        const folders = await repo
          .select()
          .from(projectFolders)
          .where(
            and(
              eq(projectFolders.workspaceId, ctx.workspaceId),
              eq(projectFolders.projectId, request.params.projectId),
            ),
          )
          .orderBy(asc(projectFolders.name));

        return { folders };
      },
    );

    app.post(
      "/api/v1/workspace/projects/:projectId/folders",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
          body: createProjectFolderSchema,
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
        requireActiveWritableWorkspace(ctx);

        if (!canMutateTasks(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Permission denied.");
        }

        const [project] = await repo
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!project) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        const [existing] = await repo
          .select()
          .from(projectFolders)
          .where(
            and(
              eq(projectFolders.workspaceId, ctx.workspaceId),
              eq(projectFolders.projectId, project.id),
              eq(projectFolders.name, request.body.name),
            ),
          )
          .limit(1);

        if (existing) {
          return reply.status(200).send({ folder: existing });
        }

        const [created] = await repo
          .insert(projectFolders)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            projectId: project.id,
            name: request.body.name,
            createdById: actor.userId,
          })
          .returning();

        return reply.status(201).send({ folder: created });
      },
    );

    app.delete(
      "/api/v1/workspace/projects/:projectId/folders/:folderId",
      {
        schema: {
          params: z.object({
            projectId: z.string().min(1),
            folderId: z.string().min(1),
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
        requireActiveWritableWorkspace(ctx);

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Permission denied.");
        }

        const [deleted] = await repo
          .delete(projectFolders)
          .where(
            and(
              eq(projectFolders.id, request.params.folderId),
              eq(projectFolders.projectId, request.params.projectId),
              eq(projectFolders.workspaceId, ctx.workspaceId),
            ),
          )
          .returning();

        if (!deleted) {
          throw new ApiHttpError(404, "FOLDER_NOT_FOUND", "Folder not found.");
        }

        await repo
          .update(deliverables)
          .set({ folderName: null, updatedAt: new Date() })
          .where(
            and(
              eq(deliverables.workspaceId, ctx.workspaceId),
              eq(deliverables.projectId, request.params.projectId),
              eq(deliverables.folderName, deleted.name),
            ),
          );

        return { deleted: true, folderId: deleted.id };
      },
    );

    app.patch(
      "/api/v1/workspace/videos/assets/:assetId",
      {
        schema: {
          params: z.object({ assetId: z.string().min(1) }),
          body: updateVideoAssetSchema,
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
        requireActiveWritableWorkspace(ctx);

        if (!canMutateTasks(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Permission denied.");
        }

        const [existing] = await repo
          .select()
          .from(deliverables)
          .where(
            and(
              eq(deliverables.id, request.params.assetId),
              eq(deliverables.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "ASSET_NOT_FOUND", "Video asset not found.");
        }

        const [updated] = await repo
          .update(deliverables)
          .set({
            name: request.body.title ?? existing.name,
            folderName:
              request.body.folderName === undefined
                ? existing.folderName
                : request.body.folderName,
            updatedAt: new Date(),
          })
          .where(eq(deliverables.id, existing.id))
          .returning();

        const [visible] = await repo
          .select({ id: versions.id })
          .from(versions)
          .where(
            and(
              eq(versions.deliverableId, existing.id),
              eq(versions.isClientVisible, true),
              isNull(versions.deletedAt),
            ),
          )
          .limit(1);

        return { asset: toAssetWire(updated!, { isClientVisible: Boolean(visible) }) };
      },
    );

    app.get(
      "/api/v1/workspace/projects/:projectId/members",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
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
        requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

        const [project] = await repo
          .select({ id: projects.id, clientId: projects.clientId })
          .from(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!project) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        const members = await repo
          .select({
            id: workspaceMembers.id,
            userId: workspaceMembers.userId,
            role: workspaceMembers.role,
            employmentType: workspaceMembers.employmentType,
            clientId: workspaceMembers.clientId,
            name: users.name,
            email: users.email,
          })
          .from(workspaceMembers)
          .innerJoin(users, eq(workspaceMembers.userId, users.id))
          .where(eq(workspaceMembers.workspaceId, ctx.workspaceId))
          .orderBy(asc(users.name));

        const accessRows = await repo
          .select({ memberId: clientProjectAccess.memberId })
          .from(clientProjectAccess)
          .where(
            and(
              eq(clientProjectAccess.workspaceId, ctx.workspaceId),
              eq(clientProjectAccess.projectId, project.id),
            ),
          );

        const accessSet = new Set(accessRows.map((a) => a.memberId));

        const assignmentRows = await repo
          .select({
            memberId: projectMemberAssignments.memberId,
            folderName: projectMemberAssignments.folderName,
          })
          .from(projectMemberAssignments)
          .where(
            and(
              eq(projectMemberAssignments.workspaceId, ctx.workspaceId),
              eq(projectMemberAssignments.projectId, project.id),
            ),
          );

        const assignedFoldersMap = new Map<string, Set<string>>();
        const assignedProjectSet = new Set<string>();
        for (const row of assignmentRows) {
          if (row.folderName === null) {
            assignedProjectSet.add(row.memberId);
          } else {
            const set = assignedFoldersMap.get(row.memberId) ?? new Set<string>();
            set.add(row.folderName);
            assignedFoldersMap.set(row.memberId, set);
          }
        }

        return {
          members: members.map((m) => ({
            ...m,
            hasProjectAccess:
              m.role !== "client_reviewer" ? true : accessSet.has(m.id),
            isAssignedToProject: assignedProjectSet.has(m.id),
            assignedFolders: Array.from(assignedFoldersMap.get(m.id) ?? []),
          })),
        };
      },
    );

    app.put(
      "/api/v1/workspace/projects/:projectId/member-assignments",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
          body: assignProjectMemberSchema,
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
        requireActiveWritableWorkspace(ctx);

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Permission denied.");
        }

        const [project] = await repo
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!project) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        const [member] = await repo
          .select()
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.id, request.body.memberId),
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!member) {
          throw new ApiHttpError(404, "MEMBER_NOT_FOUND", "Member not found.");
        }

        if (member.role === "client_reviewer") {
          throw new ApiHttpError(
            400,
            "INVALID_MEMBER",
            "Target member must be an internal studio collaborator.",
          );
        }

        const folderName = request.body.folderName?.trim() || null;
        const folderCond = folderName
          ? eq(projectMemberAssignments.folderName, folderName)
          : isNull(projectMemberAssignments.folderName);

        if (request.body.assigned) {
          const [existing] = await repo
            .select({ id: projectMemberAssignments.id })
            .from(projectMemberAssignments)
            .where(
              and(
                eq(projectMemberAssignments.workspaceId, ctx.workspaceId),
                eq(projectMemberAssignments.projectId, project.id),
                eq(projectMemberAssignments.memberId, member.id),
                folderCond,
              ),
            )
            .limit(1);

          if (!existing) {
            await repo.insert(projectMemberAssignments).values({
              id: generateId(),
              workspaceId: ctx.workspaceId,
              projectId: project.id,
              memberId: member.id,
              folderName,
              assignedById: actor.userId,
            });
          }
        } else {
          await repo
            .delete(projectMemberAssignments)
            .where(
              and(
                eq(projectMemberAssignments.workspaceId, ctx.workspaceId),
                eq(projectMemberAssignments.projectId, project.id),
                eq(projectMemberAssignments.memberId, member.id),
                folderCond,
              ),
            );
        }

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "project.member_assigned",
          targetType: "project",
          targetId: project.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            memberId: member.id,
            folderName,
            assigned: request.body.assigned,
          },
        });

        return {
          memberId: member.id,
          projectId: project.id,
          folderName,
          assigned: request.body.assigned,
        };
      },
    );

    app.put(
      "/api/v1/workspace/projects/:projectId/client-access",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
          body: updateProjectClientAccessSchema,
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
        requireActiveWritableWorkspace(ctx);

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Permission denied.");
        }

        const [project] = await repo
          .select({ id: projects.id, clientId: projects.clientId })
          .from(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!project) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        const [member] = await repo
          .select()
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.id, request.body.memberId),
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!member) {
          throw new ApiHttpError(404, "MEMBER_NOT_FOUND", "Member not found.");
        }

        if (member.role !== "client_reviewer" || !member.clientId) {
          throw new ApiHttpError(
            400,
            "INVALID_CLIENT_MEMBER",
            "Target member must be a client_reviewer bound to a client.",
          );
        }

        if (request.body.granted) {
          const [existing] = await repo
            .select({ id: clientProjectAccess.id })
            .from(clientProjectAccess)
            .where(
              and(
                eq(clientProjectAccess.workspaceId, ctx.workspaceId),
                eq(clientProjectAccess.memberId, member.id),
                eq(clientProjectAccess.projectId, project.id),
              ),
            )
            .limit(1);

          if (!existing) {
            await repo.insert(clientProjectAccess).values({
              id: generateId(),
              workspaceId: ctx.workspaceId,
              clientId: member.clientId,
              memberId: member.id,
              projectId: project.id,
            });
          }
        } else {
          await repo
            .delete(clientProjectAccess)
            .where(
              and(
                eq(clientProjectAccess.workspaceId, ctx.workspaceId),
                eq(clientProjectAccess.memberId, member.id),
                eq(clientProjectAccess.projectId, project.id),
              ),
            );
        }

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "project.client_access_updated",
          targetType: "project",
          targetId: project.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            memberId: member.id,
            granted: request.body.granted,
          },
        });

        return {
          memberId: member.id,
          projectId: project.id,
          granted: request.body.granted,
        };
      },
    );
  };
}
