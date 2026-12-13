import {
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  asc,
  desc,
  eq,
  generateId,
  outboxEvents,
  projectMemberAssignments,
  projects,
  scriptApprovals,
  scriptComments,
  scripts,
  scriptVersions,
  tasks,
  users,
  workflowStatuses,
  workspaceMembers,
  writeAuditLog,
  type Database,
  createRepository,
  type ScopedRepository,
} from "@repo/db";
import {
  approveScriptSchema,
  canAccessScriptsArea,
  canApproveScript,
  canConvertScriptToProject,
  canCreateScript,
  canEditScript,
  canViewScriptByVisibility,
  convertScriptToProjectSchema,
  createScriptCommentSchema,
  createScriptSchema,
  createScriptVersionSchema,
  DEFAULT_WORKFLOW_STATUSES,
  INTERNAL_TENANT_ROLES,
  updateScriptSchema,
  type WorkspaceRole,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { generateNKeysBetween } from "fractional-indexing";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { assertInWorkspace } from "../lib/assert-in-workspace.js";
import { ApiHttpError } from "../lib/errors.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";

export interface ScriptRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const SCRIPT_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

export function createScriptRoutes(deps: ScriptRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  return async (app) => {
    async function loadAssignedProjectSet(
      repo: ScopedRepository,
      workspaceId: string,
      userId: string,
    ): Promise<Set<string>> {
      const rows = await repo
        .select({ projectId: projectMemberAssignments.projectId })
        .from(projectMemberAssignments)
        .innerJoin(
          workspaceMembers,
          eq(projectMemberAssignments.memberId, workspaceMembers.id),
        )
        .where(
          and(
            eq(projectMemberAssignments.workspaceId, workspaceId),
            eq(workspaceMembers.userId, userId),
          ),
        );
      return new Set(rows.map((r) => r.projectId));
    }

    app.get("/api/v1/workspace/scripts", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, SCRIPT_ROLES);
      if (!canAccessScriptsArea(ctx.role, ctx.isPlatformAdmin)) {
        throw new ApiHttpError(403, "FORBIDDEN", "Scripts access denied.");
      }

      const [allScripts, assignedSet] = await Promise.all([
        repo
          .select()
          .from(scripts)
          .where(eq(scripts.workspaceId, ctx.workspaceId))
          .orderBy(desc(scripts.updatedAt)),
        loadAssignedProjectSet(repo, ctx.workspaceId, actor.userId),
      ]);

      const visible = allScripts.filter((s) =>
        canViewScriptByVisibility({
          role: ctx.role,
          isPlatformAdmin: ctx.isPlatformAdmin,
          userId: actor.userId,
          visibility: s.visibility,
          createdByUserId: s.createdByUserId,
          allowedUserIds: s.allowedUserIds ?? [],
          isAssignedToProject: Boolean(s.projectId && assignedSet.has(s.projectId)),
        }),
      );

      return { scripts: visible };
    });

    app.post(
      "/api/v1/workspace/scripts",
      {
        schema: {
          body: createScriptSchema,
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
        requireActiveWritableWorkspace(ctx, SCRIPT_ROLES);
        if (!canCreateScript(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only owners, project managers, and scriptwriters can create scripts.",
          );
        }

        await assertInWorkspace(repo, "project", request.body.projectId);

        const [created] = await repo
          .insert(scripts)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            projectId: request.body.projectId ?? null,
            title: request.body.title,
            visibility: request.body.visibility,
            allowedUserIds: request.body.allowedUserIds ?? [],
            plainText: request.body.plainText ?? "",
            createdByUserId: actor.userId,
          })
          .returning();

        return reply.status(201).send({ script: created });
      },
    );

    app.get(
      "/api/v1/workspace/scripts/:scriptId",
      {
        schema: {
          params: z.object({ scriptId: z.string().min(1) }),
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
        requireWorkspaceMember(ctx, SCRIPT_ROLES);

        const [script] = await repo
          .select()
          .from(scripts)
          .where(
            and(
              eq(scripts.id, request.params.scriptId),
              eq(scripts.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        if (!script) {
          throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
        }

        const assignedSet = await loadAssignedProjectSet(repo, ctx.workspaceId, actor.userId);
        if (
          !canViewScriptByVisibility({
            role: ctx.role,
            isPlatformAdmin: ctx.isPlatformAdmin,
            userId: actor.userId,
            visibility: script.visibility,
            createdByUserId: script.createdByUserId,
            allowedUserIds: script.allowedUserIds ?? [],
            isAssignedToProject: Boolean(
              script.projectId && assignedSet.has(script.projectId),
            ),
          })
        ) {
          throw new ApiHttpError(403, "FORBIDDEN", "You do not have access to this script.");
        }

        const [versions, comments, approvals] = await Promise.all([
          repo
            .select()
            .from(scriptVersions)
            .where(eq(scriptVersions.scriptId, script.id))
            .orderBy(desc(scriptVersions.versionNumber)),
          repo
            .select({
              id: scriptComments.id,
              blockId: scriptComments.blockId,
              authorUserId: scriptComments.authorUserId,
              authorName: users.name,
              body: scriptComments.body,
              resolvedAt: scriptComments.resolvedAt,
              createdAt: scriptComments.createdAt,
            })
            .from(scriptComments)
            .innerJoin(users, eq(scriptComments.authorUserId, users.id))
            .where(eq(scriptComments.scriptId, script.id))
            .orderBy(asc(scriptComments.createdAt)),
          repo
            .select()
            .from(scriptApprovals)
            .where(eq(scriptApprovals.scriptId, script.id))
            .orderBy(desc(scriptApprovals.createdAt)),
        ]);

        return { script, versions, comments, approvals };
      },
    );

    app.patch(
      "/api/v1/workspace/scripts/:scriptId",
      {
        schema: {
          params: z.object({ scriptId: z.string().min(1) }),
          body: updateScriptSchema,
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
        requireActiveWritableWorkspace(ctx, SCRIPT_ROLES);
        if (!canEditScript(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Editors have read/comment access only.");
        }

        const [existing] = await repo
          .select()
          .from(scripts)
          .where(
            and(
              eq(scripts.id, request.params.scriptId),
              eq(scripts.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        if (!existing) {
          throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
        }

        await assertInWorkspace(repo, "project", request.body.projectId);

        const [updated] = await repo
          .update(scripts)
          .set({
            ...(request.body.title !== undefined ? { title: request.body.title } : {}),
            ...(request.body.projectId !== undefined
              ? { projectId: request.body.projectId }
              : {}),
            ...(request.body.visibility !== undefined
              ? { visibility: request.body.visibility }
              : {}),
            ...(request.body.allowedUserIds !== undefined
              ? { allowedUserIds: request.body.allowedUserIds }
              : {}),
            ...(request.body.yjsState !== undefined
              ? { yjsState: request.body.yjsState }
              : {}),
            ...(request.body.plainText !== undefined
              ? { plainText: request.body.plainText }
              : {}),
            ...(request.body.approvalStatus !== undefined
              ? { approvalStatus: request.body.approvalStatus }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(scripts.id, existing.id))
          .returning();

        return { script: updated };
      },
    );

    app.post(
      "/api/v1/workspace/scripts/:scriptId/versions",
      {
        schema: {
          params: z.object({ scriptId: z.string().min(1) }),
          body: createScriptVersionSchema,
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
        requireActiveWritableWorkspace(ctx, SCRIPT_ROLES);
        if (!canEditScript(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Cannot create script versions.");
        }

        const [script] = await repo
          .select()
          .from(scripts)
          .where(
            and(
              eq(scripts.id, request.params.scriptId),
              eq(scripts.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        if (!script) {
          throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
        }

        const latest = await repo
          .select({ versionNumber: scriptVersions.versionNumber })
          .from(scriptVersions)
          .where(eq(scriptVersions.scriptId, script.id))
          .orderBy(desc(scriptVersions.versionNumber))
          .limit(1);

        const nextVer = (latest[0]?.versionNumber ?? 0) + 1;
        const [created] = await repo
          .insert(scriptVersions)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            scriptId: script.id,
            versionNumber: nextVer,
            label: request.body.label,
            reason: request.body.reason,
            yjsState: script.yjsState,
            plainText: script.plainText,
            createdByUserId: actor.userId,
          })
          .returning();

        return reply.status(201).send({ version: created });
      },
    );

    app.post(
      "/api/v1/workspace/scripts/:scriptId/versions/:versionId/restore",
      {
        schema: {
          params: z.object({
            scriptId: z.string().min(1),
            versionId: z.string().min(1),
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
        requireActiveWritableWorkspace(ctx, SCRIPT_ROLES);
        if (!canEditScript(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Cannot restore script versions.");
        }

        const [ver] = await repo
          .select()
          .from(scriptVersions)
          .where(
            and(
              eq(scriptVersions.id, request.params.versionId),
              eq(scriptVersions.scriptId, request.params.scriptId),
              eq(scriptVersions.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        if (!ver) {
          throw new ApiHttpError(404, "VERSION_NOT_FOUND", "Version not found.");
        }

        const [updated] = await repo
          .update(scripts)
          .set({
            yjsState: ver.yjsState,
            plainText: ver.plainText,
            updatedAt: new Date(),
          })
          .where(eq(scripts.id, request.params.scriptId))
          .returning();

        return { script: updated };
      },
    );

    app.post(
      "/api/v1/workspace/scripts/:scriptId/comments",
      {
        schema: {
          params: z.object({ scriptId: z.string().min(1) }),
          body: createScriptCommentSchema,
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
        requireActiveWritableWorkspace(ctx, SCRIPT_ROLES);

        const [script] = await repo
          .select()
          .from(scripts)
          .where(
            and(
              eq(scripts.id, request.params.scriptId),
              eq(scripts.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        if (!script) {
          throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
        }

        const [created] = await repo
          .insert(scriptComments)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            scriptId: script.id,
            blockId: request.body.blockId,
            authorUserId: actor.userId,
            body: request.body.body,
          })
          .returning();

        return reply.status(201).send({
          comment: {
            ...created,
            authorName: actor.name,
          },
        });
      },
    );

    app.patch(
      "/api/v1/workspace/scripts/:scriptId/comments/:commentId/resolve",
      {
        schema: {
          params: z.object({
            scriptId: z.string().min(1),
            commentId: z.string().min(1),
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
        requireActiveWritableWorkspace(ctx, SCRIPT_ROLES);

        const [resolved] = await repo
          .update(scriptComments)
          .set({ resolvedAt: new Date(), resolvedByUserId: actor.userId })
          .where(
            and(
              eq(scriptComments.id, request.params.commentId),
              eq(scriptComments.scriptId, request.params.scriptId),
              eq(scriptComments.workspaceId, ctx.workspaceId),
            ),
          )
          .returning({ id: scriptComments.id });
        if (!resolved) {
          throw new ApiHttpError(404, "COMMENT_NOT_FOUND", "Comment not found.");
        }
        return { ok: true };
      },
    );

    app.post(
      "/api/v1/workspace/scripts/:scriptId/approve",
      {
        schema: {
          params: z.object({ scriptId: z.string().min(1) }),
          body: approveScriptSchema,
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
        requireActiveWritableWorkspace(ctx, SCRIPT_ROLES);
        if (!canApproveScript(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only owners and project managers can approve scripts.",
          );
        }

        const [script] = await repo
          .select()
          .from(scripts)
          .where(
            and(
              eq(scripts.id, request.params.scriptId),
              eq(scripts.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        if (!script) {
          throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
        }

        const nextStatus =
          request.body.decision === "approved" ? "approved" : "draft";

        const [updated] = await repo
          .update(scripts)
          .set({ approvalStatus: nextStatus, updatedAt: new Date() })
          .where(eq(scripts.id, script.id))
          .returning();

        await repo.insert(scriptApprovals).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          scriptId: script.id,
          actorUserId: actor.userId,
          decision: request.body.decision,
          note: request.body.note ?? null,
        });

        await writeAuditLog(repo, {
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "script.reviewed",
          targetType: "script",
          targetId: script.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: { decision: request.body.decision },
        });

        return { script: updated };
      },
    );

    app.post(
      "/api/v1/workspace/scripts/:scriptId/convert-to-project",
      {
        schema: {
          params: z.object({ scriptId: z.string().min(1) }),
          body: convertScriptToProjectSchema,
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
        requireActiveWritableWorkspace(ctx, SCRIPT_ROLES);
        if (!canConvertScriptToProject(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only owners and project managers can convert scripts into projects.",
          );
        }

        const [script] = await repo
          .select()
          .from(scripts)
          .where(
            and(
              eq(scripts.id, request.params.scriptId),
              eq(scripts.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);
        if (!script) {
          throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
        }

        // Idempotency check via outbox_events
        const [existingOutbox] = await repo
          .select()
          .from(outboxEvents)
          .where(
            and(
              eq(outboxEvents.workspaceId, ctx.workspaceId),
              eq(outboxEvents.idempotencyKey, request.body.idempotencyKey),
            ),
          )
          .limit(1);

        if (existingOutbox && existingOutbox.payload?.projectId) {
          const [existingProj] = await repo
            .select()
            .from(projects)
            .where(eq(projects.id, String(existingOutbox.payload.projectId)))
            .limit(1);
          if (existingProj) {
            return {
              project: existingProj,
              tasksCreated: Number(existingOutbox.payload.tasksCreated ?? 0),
            };
          }
        }

        const result = await repo.transaction(async (tx) => {
          const projectId = generateId();
          const [proj] = await tx
            .insert(projects)
            .values({
              id: projectId,
              workspaceId: ctx.workspaceId,
              name: request.body.projectName ?? script.title,
              status: "active",
              createdById: actor.userId,
            })
            .returning();

          // Ensure workspace workflow statuses exist
          let statuses = await tx
            .select()
            .from(workflowStatuses)
            .where(eq(workflowStatuses.workspaceId, ctx.workspaceId))
            .orderBy(asc(workflowStatuses.position));

          if (statuses.length === 0) {
            statuses = await tx
              .insert(workflowStatuses)
              .values(
                DEFAULT_WORKFLOW_STATUSES.map((st, idx) => ({
                  id: generateId(),
                  workspaceId: ctx.workspaceId,
                  label: st.label,
                  color: st.color,
                  systemCategory: st.systemCategory,
                  position: idx,
                  isDefault: idx === 0,
                })),
              )
              .returning();
          }

          const firstStatusId = statuses[0]?.id;
          const sectionTitles = request.body.sectionTitles?.length
            ? request.body.sectionTitles
            : ["Script Breakdown & Pre-Production"];

          let tasksCreated = 0;
          if (firstStatusId) {
            const positions = generateNKeysBetween(null, null, sectionTitles.length);
            for (let i = 0; i < sectionTitles.length; i += 1) {
              await tx.insert(tasks).values({
                id: generateId(),
                workspaceId: ctx.workspaceId,
                projectId,
                statusId: firstStatusId,
                title: sectionTitles[i]!,
                position: positions[i]!,
                createdById: actor.userId,
              });
              tasksCreated += 1;
            }
          }

          await tx
            .update(scripts)
            .set({
              convertedProjectId: projectId,
              projectId,
              updatedAt: new Date(),
            })
            .where(eq(scripts.id, script.id));

          await tx.insert(outboxEvents).values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            eventType: "script.converted_to_project",
            idempotencyKey: request.body.idempotencyKey,
            payload: { scriptId: script.id, projectId, tasksCreated },
            processedAt: new Date(),
          });

          return { project: proj, tasksCreated };
        });

        await writeAuditLog(repo, {
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "script.converted_to_project",
          targetType: "script",
          targetId: script.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            projectId: result.project?.id,
            tasksCreated: result.tasksCreated,
          },
        });

        return reply.status(201).send(result);
      },
    );
  };
}
