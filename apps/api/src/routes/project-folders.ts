import type { AppAuth } from "@repo/auth";
import {
  and,
  asc,
  auditLogs,
  clientProjectAccess,
  eq,
  generateId,
  inArray,
  isNull,
  projectFolders,
  projectMemberAssignments,
  projects,
  users,
  deliverables,
  versions,
  workspaceMembers,
  type Database,
} from "@repo/db";
import { actorUserId, toPerm } from "@repo/authz";
import {
  assignProjectMemberSchema,
  createProjectFolderSchema,
  updateProjectClientAccessSchema,
  updateVideoAssetSchema,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { lockMemberRows } from "../commands/member-locks.js";
import { AccessChanges, currentEpoch } from "../commands/access-changes.js";
import { reviewSeats } from "../commands/reviews.js";
import { ApiHttpError } from "../lib/errors.js";
import { toAssetWire } from "../lib/media-wire.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface ProjectFolderRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  redis?: Redis;
}

export function createProjectFolderRoutes(
  deps: ProjectFolderRoutesDeps,
): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      "/api/v1/workspace/projects/:projectId/folders",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const { projectId } = request.params;
        const policy = await authz.authorize({ kind: "project", id: projectId }, "view");
        authz.assert(policy, { kind: "workspace", id: workspaceId }, "view_studio");

        // A task alone shows the project, not its other content: only the
        // folders that hold that task's deliverables.
        let own: string[] | null = null;
        if (policy.memberProjectIds !== null && !policy.memberProjectIds.has(projectId)) {
          const rows = await repo
            .select({ folderName: deliverables.folderName })
            .from(deliverables)
            .where(
              and(
                eq(deliverables.projectId, projectId),
                inArray(deliverables.taskId, [...policy.assignedTaskIds]),
              ),
            );
          own = rows.flatMap((row) => row.folderName ?? []);
        }

        const folders = await repo
          .select()
          .from(projectFolders)
          .where(
            and(
              eq(projectFolders.workspaceId, workspaceId),
              eq(projectFolders.projectId, projectId),
              own === null ? undefined : inArray(projectFolders.name, own),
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const ref = { kind: "project", id: request.params.projectId } as const;
        const policy = await authz.authorize(ref, "create_folder");
        const project = policy.projects.get(ref.id)!;

        const [existing] = await repo
          .select()
          .from(projectFolders)
          .where(
            and(
              eq(projectFolders.workspaceId, workspaceId),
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
            workspaceId: workspaceId,
            projectId: project.id,
            name: request.body.name,
            createdById: actorUserId(authz.actor),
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        await authz.authorize({ kind: "project", id: request.params.projectId }, "delete_folder");

        const [deleted] = await repo
          .delete(projectFolders)
          .where(
            and(
              eq(projectFolders.id, request.params.folderId),
              eq(projectFolders.projectId, request.params.projectId),
              eq(projectFolders.workspaceId, workspaceId),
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
              eq(deliverables.workspaceId, workspaceId),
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const id = request.params.assetId;
        const policy = await authz.authorize({ kind: "deliverable", id }, "update");

        const [existing] = await repo.select().from(deliverables).where(eq(deliverables.id, id)).limit(1);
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

        return {
          asset: {
            ...toAssetWire(updated!, { isClientVisible: Boolean(visible) }),
            _perm: toPerm(authz.allowedActions(policy, { kind: "deliverable", id }), updated!.rowVersion),
          },
        };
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        await authz.authorize({ kind: "project", id: request.params.projectId }, "view_members");

        const [project] = await repo
          .select({ id: projects.id, clientId: projects.clientId })
          .from(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, workspaceId),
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
          .where(eq(workspaceMembers.workspaceId, workspaceId))
          .orderBy(asc(users.name));

        const accessRows = await repo
          .select({ memberId: clientProjectAccess.memberId })
          .from(clientProjectAccess)
          .where(
            and(
              eq(clientProjectAccess.workspaceId, workspaceId),
              eq(clientProjectAccess.projectId, project.id),
            ),
          );

        const accessSet = new Set(accessRows.map((a) => a.memberId));

        const assignmentRows = await repo
          .select({ memberId: projectMemberAssignments.memberId })
          .from(projectMemberAssignments)
          .where(
            and(
              eq(projectMemberAssignments.workspaceId, workspaceId),
              eq(projectMemberAssignments.projectId, project.id),
            ),
          );
        // Any row grants the whole project, folder-era ones included.
        const assignedProjectSet = new Set(assignmentRows.map((row) => row.memberId));

        return {
          members: members.map((m) => ({
            ...m,
            hasProjectAccess:
              m.role !== "client_reviewer" ? true : accessSet.has(m.id),
            isAssignedToProject: assignedProjectSet.has(m.id),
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const policy = await authz.authorize(
          { kind: "project", id: request.params.projectId },
          "manage_access",
        );
        const project = policy.projects.get(request.params.projectId)!;

        const [member] = await repo
          .select()
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.id, request.body.memberId),
              eq(workspaceMembers.workspaceId, workspaceId),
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

        // Removing takes every row, so none from the folder era is left granting access.
        const theirs = and(
          eq(projectMemberAssignments.workspaceId, workspaceId),
          eq(projectMemberAssignments.projectId, project.id),
          eq(projectMemberAssignments.memberId, member.id),
        );

        const access = new AccessChanges();
        await repo.transaction(async (tx) => {
          // Lock order (§6.6): the member row before any assignment is deleted.
          const [locked] = await lockMemberRows(tx, [member.id]);
          if (!locked || locked.role === "client_reviewer") {
            throw new ApiHttpError(409, "MEMBER_CHANGED", "This member changed while you were editing. Reload and try again.");
          }
          if (request.body.assigned) {
            const [existing] = await tx
              .select({ id: projectMemberAssignments.id })
              .from(projectMemberAssignments)
              .where(theirs)
              .limit(1);

            if (!existing) {
              await tx.insert(projectMemberAssignments).values({
                id: generateId(),
                workspaceId: workspaceId,
                projectId: project.id,
                memberId: member.id,
                assignedById: actorUserId(authz.actor),
              });
            }
          } else {
            await tx.delete(projectMemberAssignments).where(theirs);
          }

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            actorUserId: actorUserId(authz.actor),
            action: "project.member_assigned",
            targetType: "project",
            targetId: project.id,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
            metadata: {
              memberId: member.id,
              assigned: request.body.assigned,
            },
          });

          await reviewSeats.reconcile(tx, {
            userIds: [member.userId],
            cause: "assignment_removed",
            audit: { actorUserId: actorUserId(authz.actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
          });

          if (!request.body.assigned) {
            await access.record(tx, {
              memberId: member.id,
              userId: member.userId,
              change: "assignment_removed",
              projectIds: [project.id],
              epoch: await currentEpoch(tx, member.id),
              actorUserId: actorUserId(authz.actor),
            });
          }
        });
        await access.publish(deps.redis);

        return {
          memberId: member.id,
          projectId: project.id,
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const policy = await authz.authorize(
          { kind: "project", id: request.params.projectId },
          "manage_access",
        );
        const project = policy.projects.get(request.params.projectId)!;

        const [member] = await repo
          .select()
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.id, request.body.memberId),
              eq(workspaceMembers.workspaceId, workspaceId),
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

        const clientId: string = member.clientId;
        const access = new AccessChanges();
        await repo.transaction(async (tx) => {
          // Lock order (§6.6): the member row before any grant is deleted.
          const [locked] = await lockMemberRows(tx, [member.id]);
          if (!locked || locked.role !== "client_reviewer" || locked.clientId !== clientId) {
            throw new ApiHttpError(409, "MEMBER_CHANGED", "This member changed while you were editing. Reload and try again.");
          }
          if (request.body.granted) {
            const [existing] = await tx
              .select({ id: clientProjectAccess.id })
              .from(clientProjectAccess)
              .where(
                and(
                  eq(clientProjectAccess.workspaceId, workspaceId),
                  eq(clientProjectAccess.memberId, member.id),
                  eq(clientProjectAccess.projectId, project.id),
                ),
              )
              .limit(1);

            if (!existing) {
              await tx.insert(clientProjectAccess).values({
                id: generateId(),
                workspaceId: workspaceId,
                clientId,
                memberId: member.id,
                projectId: project.id,
              });
            }
          } else {
            await tx
              .delete(clientProjectAccess)
              .where(
                and(
                  eq(clientProjectAccess.workspaceId, workspaceId),
                  eq(clientProjectAccess.memberId, member.id),
                  eq(clientProjectAccess.projectId, project.id),
                ),
              );
          }

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            actorUserId: actorUserId(authz.actor),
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

          await reviewSeats.reconcile(tx, {
            userIds: [member.userId],
            cause: "grant_removed",
            audit: { actorUserId: actorUserId(authz.actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
          });

          if (!request.body.granted) {
            await access.record(tx, {
              memberId: member.id,
              userId: member.userId,
              change: "grant_removed",
              projectIds: [project.id],
              epoch: await currentEpoch(tx, member.id),
              actorUserId: actorUserId(authz.actor),
            });
          }
        });
        await access.publish(deps.redis);

        return {
          memberId: member.id,
          projectId: project.id,
          granted: request.body.granted,
        };
      },
    );
  };
}
