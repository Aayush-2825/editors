import {
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  auditLogs,
  clients,
  desc,
  eq,
  generateId,
  projectMemberAssignments,
  projects,
  tasks,
  workflowStatuses,
  workspaceMembers,
  createRepository,
  type Database,
  countWhere,
  count,
  not,
  inArray,
} from "@repo/db";
import {
  canClaimProject,
  canManageProjectsAndWorkflow,
  createProjectSchema,
  INTERNAL_TENANT_ROLES,
  updateProjectSchema,
  type WorkspaceRole,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError, isForeignKeyViolation } from "../lib/errors.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";
import { ensureWorkspaceWorkflowStatuses } from "../services/workflow-service.js";

export interface ProjectRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const INTERNAL_OR_PLATFORM_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

const LEDGER_FOREIGN_KEYS = [
  "editor_ledger_entries_ws_deliverable_fk",
  "editor_ledger_entries_ws_review_request_fk",
];

export function createProjectRoutes(deps: ProjectRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  return async (app) => {
    app.get("/api/v1/workspace/projects", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

      const projectRows = await repo
        .select({
          id: projects.id,
          workspaceId: projects.workspaceId,
          clientId: projects.clientId,
          clientName: clients.name,
          clientCompany: clients.company,
          name: projects.name,
          description: projects.description,
          status: projects.status,
          dueAt: projects.dueAt,
          createdById: projects.createdById,
          createdAt: projects.createdAt,
          updatedAt: projects.updatedAt,
        })
        .from(projects)
        .leftJoin(
          clients,
          and(
            eq(projects.clientId, clients.id),
            eq(clients.workspaceId, ctx.workspaceId),
          ),
        )
        .where(eq(projects.workspaceId, ctx.workspaceId))
        .orderBy(desc(projects.updatedAt));

      const countsRows = await repo
        .select({
          projectId: tasks.projectId,
          totalCount: count(),
          openCount: countWhere(
            not(inArray(workflowStatuses.systemCategory, ["approved", "delivered", "archived"])),
          ),
        })
        .from(tasks)
        .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
        .where(eq(tasks.workspaceId, ctx.workspaceId))
        .groupBy(tasks.projectId);

      const countsMap = new Map(
        countsRows.map((row) => [
          row.projectId,
          { totalTasks: row.totalCount, openTasks: row.openCount },
        ]),
      );

      const assignmentRows = await repo
        .select({
          projectId: projectMemberAssignments.projectId,
          folderName: projectMemberAssignments.folderName,
        })
        .from(projectMemberAssignments)
        .innerJoin(
          workspaceMembers,
          eq(projectMemberAssignments.memberId, workspaceMembers.id),
        )
        .where(
          and(
            eq(projectMemberAssignments.workspaceId, ctx.workspaceId),
            eq(workspaceMembers.userId, actor.userId),
          ),
        );

      const taskAssignedRows = await repo
        .selectDistinct({ projectId: tasks.projectId })
        .from(tasks)
        .where(
          and(
            eq(tasks.workspaceId, ctx.workspaceId),
            eq(tasks.assigneeId, actor.userId),
          ),
        );

      const assignedProjectIds = new Set<string>([
        ...assignmentRows.map((a) => a.projectId),
        ...taskAssignedRows.map((t) => t.projectId),
      ]);
      const foldersByProject = new Map<string, string[]>();
      for (const a of assignmentRows) {
        if (!a.folderName) continue;
        const list = foldersByProject.get(a.projectId) ?? [];
        if (!list.includes(a.folderName)) list.push(a.folderName);
        foldersByProject.set(a.projectId, list);
      }

      return {
        projects: projectRows.map((row) => ({
          ...row,
          totalTasks: countsMap.get(row.id)?.totalTasks ?? 0,
          openTasks: countsMap.get(row.id)?.openTasks ?? 0,
          isAssignedToMe: assignedProjectIds.has(row.id),
          assignedFolders: foldersByProject.get(row.id) ?? [],
        })),
      };
    });

    app.get(
      "/api/v1/workspace/projects/:projectId",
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
          .select({
            id: projects.id,
            workspaceId: projects.workspaceId,
            clientId: projects.clientId,
            clientName: clients.name,
            clientCompany: clients.company,
            name: projects.name,
            description: projects.description,
            status: projects.status,
            dueAt: projects.dueAt,
            createdById: projects.createdById,
            createdAt: projects.createdAt,
            updatedAt: projects.updatedAt,
          })
          .from(projects)
          .leftJoin(
            clients,
            and(
              eq(projects.clientId, clients.id),
              eq(clients.workspaceId, ctx.workspaceId),
            ),
          )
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

        const statuses = await ensureWorkspaceWorkflowStatuses(repo);

        return { project, statuses };
      },
    );

    app.post(
      "/api/v1/workspace/projects",
      {
        schema: {
          body: createProjectSchema,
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

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only agency owners or project managers can create projects.",
          );
        }

        if (request.body.clientId) {
          const [clientRow] = await repo
            .select({ id: clients.id })
            .from(clients)
            .where(
              and(
                eq(clients.id, request.body.clientId),
                eq(clients.workspaceId, ctx.workspaceId),
              ),
            )
            .limit(1);

          if (!clientRow) {
            throw new ApiHttpError(
              404,
              "CLIENT_NOT_FOUND",
              "Client organization not found in this workspace.",
            );
          }
        }

        const now = new Date();
        const projectId = generateId();

        const [created] = await repo
          .insert(projects)
          .values({
            id: projectId,
            workspaceId: ctx.workspaceId,
            clientId: request.body.clientId ?? null,
            name: request.body.name,
            description: request.body.description ?? null,
            status: request.body.status,
            dueAt: request.body.dueAt ? new Date(request.body.dueAt) : null,
            createdById: actor.userId,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        await ensureWorkspaceWorkflowStatuses(repo);

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "project.created",
          targetType: "project",
          targetId: projectId,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            name: request.body.name,
            clientId: request.body.clientId ?? null,
          },
        });

        return reply.status(201).send({ project: created });
      },
    );

    app.patch(
      "/api/v1/workspace/projects/:projectId",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
          body: updateProjectSchema,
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
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only agency owners or project managers can update projects.",
          );
        }

        const [existing] = await repo
          .select()
          .from(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        if (request.body.clientId) {
          const [clientRow] = await repo
            .select({ id: clients.id })
            .from(clients)
            .where(
              and(
                eq(clients.id, request.body.clientId),
                eq(clients.workspaceId, ctx.workspaceId),
              ),
            )
            .limit(1);
          if (!clientRow) {
            throw new ApiHttpError(
              404,
              "CLIENT_NOT_FOUND",
              "Client organization not found in this workspace.",
            );
          }
        }

        const [updated] = await repo
          .update(projects)
          .set({
            name: request.body.name ?? existing.name,
            description:
              request.body.description === undefined
                ? existing.description
                : request.body.description,
            clientId:
              request.body.clientId === undefined
                ? existing.clientId
                : request.body.clientId,
            status: request.body.status ?? existing.status,
            dueAt:
              request.body.dueAt === undefined
                ? existing.dueAt
                : request.body.dueAt
                  ? new Date(request.body.dueAt)
                  : null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(projects.id, existing.id),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "project.updated",
          targetType: "project",
          targetId: existing.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: { status: updated?.status ?? existing.status },
        });

        return { project: updated };
      },
    );

    app.delete(
      "/api/v1/workspace/projects/:projectId",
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
        requireActiveWritableWorkspace(ctx);

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only agency owners or project managers can delete projects.",
          );
        }

        const [deleted] = await repo
          .delete(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .returning({ id: projects.id, name: projects.name })
          .catch((error: unknown) => {
            // The ledger is append-only (Invariant 14), so its rows block the delete.
            if (isForeignKeyViolation(error, LEDGER_FOREIGN_KEYS)) {
              throw new ApiHttpError(
                409,
                "PROJECT_HAS_LEDGER_ENTRIES",
                "This project has payout ledger entries, which are permanent, so it cannot be deleted. Archive it instead.",
              );
            }
            throw error;
          });

        if (!deleted) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "project.deleted",
          targetType: "project",
          targetId: deleted.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: { name: deleted.name },
        });

        return { deleted: true, projectId: deleted.id };
      },
    );

    app.post(
      "/api/v1/workspace/projects/:projectId/claim",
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
        requireActiveWritableWorkspace(ctx, INTERNAL_OR_PLATFORM_ROLES);
        if (!canClaimProject(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Cannot claim projects.");
        }

        const [proj] = await repo
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        if (!proj) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        const [member] = await repo
          .select({ id: workspaceMembers.id })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
              eq(workspaceMembers.userId, actor.userId),
            ),
          )
          .limit(1);
        if (!member) {
          throw new ApiHttpError(403, "FORBIDDEN", "Workspace membership required.");
        }

        const [existing] = await repo
          .select({ id: projectMemberAssignments.id })
          .from(projectMemberAssignments)
          .where(
            and(
              eq(projectMemberAssignments.projectId, proj.id),
              eq(projectMemberAssignments.memberId, member.id),
            ),
          )
          .limit(1);

        if (!existing) {
          await repo.insert(projectMemberAssignments).values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            projectId: proj.id,
            memberId: member.id,
          });
        }

        return { claimed: true, projectId: proj.id };
      },
    );
  };
}
