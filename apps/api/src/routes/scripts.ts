import type { AppAuth } from "@repo/auth";
import {
  and,
  asc,
  auditLogs,
  desc,
  eq,
  generateId,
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
  type ScopedRepository,
  inLiveProject
} from "@repo/db";
import {
  approveScriptSchema,
  canViewScriptByVisibility,
  carriesScriptContent,
  convertScriptToProjectSchema,
  createScriptCommentSchema,
  createScriptSchema,
  createScriptVersionSchema,
  DEFAULT_WORKFLOW_STATUSES,
  scriptListQuerySchema,
  updateScriptSchema,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { generateNKeysBetween } from "fractional-indexing";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { toProjectWire } from "../lib/media-wire.js";
import { assertInWorkspace } from "../lib/assert-in-workspace.js";
import { ApiHttpError } from "../lib/errors.js";
import {
  getClientIp,
  getUserAgent,
} from "../middleware/auth-tenant.js";
import { requireWorkspaceAuthz } from "../middleware/authz.js";

/**
 * What a script and a version answer with, by name: never the document, which only the live
 * server sends (SV1b), and none of the columns of 0027 before their routes come (W3, W5).
 */
const scriptColumns = {
  id: scripts.id,
  workspaceId: scripts.workspaceId,
  projectId: scripts.projectId,
  title: scripts.title,
  visibility: scripts.visibility,
  approvalStatus: scripts.approvalStatus,
  plainText: scripts.plainText,
  allowedUserIds: scripts.allowedUserIds,
  convertedProjectId: scripts.convertedProjectId,
  createdByUserId: scripts.createdByUserId,
  createdAt: scripts.createdAt,
  updatedAt: scripts.updatedAt,
};
const scriptVersionColumns = {
  id: scriptVersions.id,
  workspaceId: scriptVersions.workspaceId,
  scriptId: scriptVersions.scriptId,
  versionNumber: scriptVersions.versionNumber,
  label: scriptVersions.label,
  reason: scriptVersions.reason,
  plainText: scriptVersions.plainText,
  createdByUserId: scriptVersions.createdByUserId,
  createdAt: scriptVersions.createdAt,
};

export interface ScriptRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

export function createScriptRoutes(deps: ScriptRoutesDeps): FastifyPluginAsyncZod {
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

    /**
     * Loads a script the caller may open: 404 when it is not in the workspace, 403 when the
     * visibility row rule hides it (the same answers as GET). Every write route goes through it.
     */
    async function loadVisibleScript(
      repo: ScopedRepository,
      ctx: { workspaceId: string; userId: string; role: Parameters<typeof canViewScriptByVisibility>[0]["role"] },
      scriptId: string,
    ) {
      const [script] = await repo
        .select()
        .from(scripts)
        .where(and(eq(scripts.id, scriptId), eq(scripts.workspaceId, ctx.workspaceId), inLiveProject(scripts.projectId)))
        .limit(1);
      if (!script) {
        throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
      }
      const assignedSet = await loadAssignedProjectSet(repo, ctx.workspaceId, ctx.userId);
      if (
        !canViewScriptByVisibility({
          role: ctx.role,
          userId: ctx.userId,
          visibility: script.visibility,
          createdByUserId: script.createdByUserId,
          allowedUserIds: script.allowedUserIds ?? [],
          isAssignedToProject: Boolean(script.projectId && assignedSet.has(script.projectId)),
        })
      ) {
        throw new ApiHttpError(403, "FORBIDDEN", "You do not have access to this script.");
      }
      return script;
    }

    app.get("/api/v1/workspace/scripts", { schema: { querystring: scriptListQuerySchema } }, async (request) => {
      const { repo, workspaceId, userId, role, _perm } = await requireWorkspaceAuthz(deps, request, "view_studio");
      
      const [allScripts, assignedSet] = await Promise.all([
        repo
          .select(scriptColumns)
          .from(scripts)
          .where(
            and(
              eq(scripts.workspaceId, workspaceId),
              inLiveProject(scripts.projectId),
              request.query.projectId === undefined ? undefined : eq(scripts.projectId, request.query.projectId),
            ),
          )
          .orderBy(desc(scripts.updatedAt)),
        loadAssignedProjectSet(repo, workspaceId, userId),
      ]);

      const visible = allScripts.filter((s) =>
        canViewScriptByVisibility({
          role: role,
          userId: userId,
          visibility: s.visibility,
          createdByUserId: s.createdByUserId,
          allowedUserIds: s.allowedUserIds ?? [],
          isAssignedToProject: Boolean(s.projectId && assignedSet.has(s.projectId)),
        }),
      );

      return { scripts: visible, _perm };
    });

    app.post(
      "/api/v1/workspace/scripts",
      {
        schema: {
          body: createScriptSchema,
        },
      },
      async (request, reply) => {
        const { repo, workspaceId, userId } = await requireWorkspaceAuthz(deps, request, "write_script");
        
        await assertInWorkspace(repo, "project", request.body.projectId);

        const [created] = await repo
          .insert(scripts)
          .values({
            id: generateId(),
            workspaceId,
            projectId: request.body.projectId ?? null,
            title: request.body.title,
            visibility: request.body.visibility,
            allowedUserIds: request.body.allowedUserIds ?? [],
            plainText: request.body.plainText ?? "",
            createdByUserId: userId,
          })
          .returning(scriptColumns);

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
        const { repo, workspaceId, userId, role, _perm } = await requireWorkspaceAuthz(deps, request, "view_studio");

        const [script] = await repo
          .select(scriptColumns)
          .from(scripts)
          .where(
            and(
              eq(scripts.id, request.params.scriptId),
              eq(scripts.workspaceId, workspaceId),
              inLiveProject(scripts.projectId),
            ),
          )
          .limit(1);
        if (!script) {
          throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
        }

        const assignedSet = await loadAssignedProjectSet(repo, workspaceId, userId);
        if (
          !canViewScriptByVisibility({
            role: role,
              userId: userId,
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
            .select(scriptVersionColumns)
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

        return { script, versions, comments, approvals, _perm };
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
        const { repo, workspaceId, userId, role } = await requireWorkspaceAuthz(deps, request, "write_script");
        
        const existing = await loadVisibleScript(repo, { workspaceId, userId, role }, request.params.scriptId);

        if (carriesScriptContent(request.body)) {
          throw new ApiHttpError(422, "SCRIPT_CONTENT_NOT_ACCEPTED", "A script's text is saved by the live editor only.");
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
            updatedAt: new Date(),
          })
          .where(eq(scripts.id, existing.id))
          .returning(scriptColumns);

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
        const { repo, workspaceId, userId, role } = await requireWorkspaceAuthz(deps, request, "write_script");
        
        const script = await loadVisibleScript(repo, { workspaceId, userId, role }, request.params.scriptId);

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
            workspaceId,
            scriptId: script.id,
            versionNumber: nextVer,
            label: request.body.label,
            reason: request.body.reason,
            yjsState: script.yjsState,
            plainText: script.plainText,
            createdByUserId: userId,
          })
          .returning(scriptVersionColumns);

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
        const { repo, workspaceId, userId, role } = await requireWorkspaceAuthz(deps, request, "write_script");
        await loadVisibleScript(repo, { workspaceId, userId, role }, request.params.scriptId);

        const [ver] = await repo
          .select({ id: scriptVersions.id })
          .from(scriptVersions)
          .where(
            and(
              eq(scriptVersions.id, request.params.versionId),
              eq(scriptVersions.scriptId, request.params.scriptId),
              eq(scriptVersions.workspaceId, workspaceId),
            ),
          )
          .limit(1);
        if (!ver) {
          throw new ApiHttpError(404, "VERSION_NOT_FOUND", "Version not found.");
        }

        // Written to the row, a restore is lost to anyone who has the script open. SV2 sends it
        // through the live document; until then it is refused.
        throw new ApiHttpError(
          409,
          "RESTORE_UNAVAILABLE",
          "Restoring a version is not available yet. The script was not changed.",
        );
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
        const { repo, workspaceId, userId, role, name } = await requireWorkspaceAuthz(deps, request, "comment_script");

        const script = await loadVisibleScript(repo, { workspaceId, userId, role }, request.params.scriptId);

        const [created] = await repo
          .insert(scriptComments)
          .values({
            id: generateId(),
            workspaceId,
            scriptId: script.id,
            blockId: request.body.blockId,
            authorUserId: userId,
            body: request.body.body,
          })
          .returning();

        return reply.status(201).send({
          comment: {
            ...created,
            authorName: name,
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
        const { repo, workspaceId, userId, role } = await requireWorkspaceAuthz(deps, request, "comment_script");
        await loadVisibleScript(repo, { workspaceId, userId, role }, request.params.scriptId);

        const [resolved] = await repo
          .update(scriptComments)
          .set({ resolvedAt: new Date(), resolvedByUserId: userId })
          .where(
            and(
              eq(scriptComments.id, request.params.commentId),
              eq(scriptComments.scriptId, request.params.scriptId),
              eq(scriptComments.workspaceId, workspaceId),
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
        const { repo, workspaceId, userId } = await requireWorkspaceAuthz(deps, request, "approve_script");
        
        const [script] = await repo
          .select()
          .from(scripts)
          .where(
            and(
              eq(scripts.id, request.params.scriptId),
              eq(scripts.workspaceId, workspaceId),
              inLiveProject(scripts.projectId),
            ),
          )
          .limit(1);
        if (!script) {
          throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
        }

        const nextStatus =
          request.body.decision === "approved" ? "approved" : "draft";

        const updated = await repo.transaction(async (tx) => {
          const [changed] = await tx
            .update(scripts)
            .set({ approvalStatus: nextStatus, updatedAt: new Date() })
            .where(eq(scripts.id, script.id))
            .returning(scriptColumns);

          await tx.insert(scriptApprovals).values({
            id: generateId(),
            workspaceId,
            scriptId: script.id,
            actorUserId: userId,
            decision: request.body.decision,
            note: request.body.note ?? null,
          });

          await writeAuditLog(tx, {
            workspaceId,
            actorUserId: userId,
            action: "script.reviewed",
            targetType: "script",
            targetId: script.id,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
            metadata: { decision: request.body.decision, before: script.approvalStatus, after: nextStatus },
          });

          return changed;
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
        const { repo, workspaceId, userId } = await requireWorkspaceAuthz(deps, request, "manage_projects");
        
        const [script] = await repo
          .select()
          .from(scripts)
          .where(
            and(
              eq(scripts.id, request.params.scriptId),
              eq(scripts.workspaceId, workspaceId),
              inLiveProject(scripts.projectId),
            ),
          )
          .limit(1);
        if (!script) {
          throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
        }

        // A8: idempotent through the script itself, not the outbox. The script row is
        // locked first, so two concurrent converts cannot both create a project; a
        // converted script returns its project, whatever key the retry carries.
        const result = await repo.transaction(async (tx) => {
          const [locked] = await tx
            .select()
            .from(scripts)
            .where(eq(scripts.id, script.id))
            .limit(1)
            .for("update");
          if (!locked) throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
          if (locked.convertedProjectId) {
            const [existingProj] = await tx
              .select()
              .from(projects)
              .where(eq(projects.id, locked.convertedProjectId))
              .limit(1);
            if (existingProj) {
              const [converted] = await tx
                .select({ metadata: auditLogs.metadata })
                .from(auditLogs)
                .where(
                  and(
                    eq(auditLogs.action, "script.converted_to_project"),
                    eq(auditLogs.targetId, script.id),
                  ),
                )
                .orderBy(desc(auditLogs.createdAt))
                .limit(1);
              return {
                replay: true as const,
                project: toProjectWire(existingProj),
                tasksCreated: Number(converted?.metadata.tasksCreated ?? 0),
              };
            }
          }

          const projectId = generateId();
          const [proj] = await tx
            .insert(projects)
            .values({
              id: projectId,
              workspaceId,
              name: request.body.projectName ?? script.title,
              status: "active",
              createdById: userId,
            })
            .returning();

          // Ensure workspace workflow statuses exist
          let statuses = await tx
            .select()
            .from(workflowStatuses)
            .where(eq(workflowStatuses.workspaceId, workspaceId))
            .orderBy(asc(workflowStatuses.position));

          if (statuses.length === 0) {
            statuses = await tx
              .insert(workflowStatuses)
              .values(
                DEFAULT_WORKFLOW_STATUSES.map((st, idx) => ({
                  id: generateId(),
                  workspaceId,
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
                workspaceId,
                projectId,
                statusId: firstStatusId,
                title: sectionTitles[i]!,
                position: positions[i]!,
                createdById: userId,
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

          await writeAuditLog(tx, {
            workspaceId,
            actorUserId: userId,
            action: "script.converted_to_project",
            targetType: "script",
            targetId: script.id,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
            metadata: {
              projectId,
              tasksCreated,
            },
          });

          return { replay: false as const, project: toProjectWire(proj!), tasksCreated };
        });

        const { replay, ...body } = result;
        return reply.status(replay ? 200 : 201).send(body);
      },
    );
  };
}
