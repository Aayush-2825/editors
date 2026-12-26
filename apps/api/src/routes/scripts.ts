import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, scriptViewCondition, toPerm, type PolicyContext, type ResourceAction, type ResourceRef } from "@repo/authz";
import {
  and,
  asc,
  auditLogs,
  comments,
  desc,
  eq,
  generateId,
  ilike,
  isNotNull,
  isNull,
  keyset,
  or,
  projects,
  publishedScriptVersion,
  scriptApprovals,
  scripts,
  scriptVersions,
  tasks,
  users,
  workflowStatuses,
  writeAuditLog,
  type Database,
} from "@repo/db";
import {
  approveScriptSchema,
  carriesScriptContent,
  convertScriptToProjectSchema,
  createScriptCommentSchema,
  createScriptSchema,
  createScriptVersionSchema,
  DEFAULT_PAGE_SIZE,
  DEFAULT_WORKFLOW_STATUSES,
  deleteScriptQuerySchema,
  pageQuerySchema,
  scriptAccessSchema,
  scriptDiffQuerySchema,
  scriptRowVersionSchema,
  scriptsQuerySchema,
  updateScriptSchema,
  updateVideoVisibilitySchema,
  type ScriptBlock,
} from "@repo/shared";
import { appendEvent, eventActorOf } from "@repo/commands";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { generateNKeysBetween } from "fractional-indexing";
import { z } from "zod";
import { createComment, setCommentResolved } from "../commands/comments.js";
import { assertScriptAllowed, projectGone, scriptCommands, scriptGone, versionGone, type ScriptCaller } from "../commands/scripts.js";
import { reviews } from "../commands/reviews.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import type { LiveScripts } from "../lib/live-scripts.js";
import { toProjectWire } from "../lib/media-wire.js";
import { diffScripts } from "../lib/script-diff.js";
import { containing } from "../lib/search.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { AuthzDeniedError, requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";

/**
 * What a script and a version answer with, by name: never the document, which only the live
 * server sends (SV1b).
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
  productionStatus: scripts.productionStatus,
  hook: scripts.hook,
  targetPlatform: scripts.targetPlatform,
  targetDurationSeconds: scripts.targetDurationSeconds,
  archivedAt: scripts.archivedAt,
  rowVersion: scripts.rowVersion,
};
/** Those columns of a whole row. */
const wireOf = <Columns extends object, Row extends Record<keyof Columns, unknown>>(columns: Columns, row: Row) =>
  Object.fromEntries(Object.keys(columns).map((field) => [field, row[field as keyof Columns]])) as Pick<Row, keyof Columns>;
const toScriptWire = (row: typeof scripts.$inferSelect) => wireOf(scriptColumns, row);
/** A page of titles: the text of each comes with the script. */
function withoutText({ plainText, ...columns }: typeof scriptColumns) {
  void plainText;
  return columns;
}
const listColumns = withoutText(scriptColumns);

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
/** A version in the list of them and by itself; its text comes with the one. */
const versionListColumns = {
  id: scriptVersions.id,
  scriptId: scriptVersions.scriptId,
  versionNumber: scriptVersions.versionNumber,
  label: scriptVersions.label,
  reason: scriptVersions.reason,
  /** Published by a person, not a copy kept before a restore: only such a one can be reviewed or shown. */
  isPublished: publishedScriptVersion(),
  reviewStatus: scriptVersions.reviewStatus,
  isClientVisible: scriptVersions.isClientVisible,
  clientDownloadEnabled: scriptVersions.clientDownloadEnabled,
  createdByUserId: scriptVersions.createdByUserId,
  createdByName: users.name,
  createdAt: scriptVersions.createdAt,
  rowVersion: scriptVersions.rowVersion,
};

const scriptParams = z.object({ scriptId: z.string().min(1) });
const versionParams = z.object({ versionId: z.string().min(1) });
const commentGone = () => new ApiHttpError(404, "COMMENT_NOT_FOUND", "Comment not found.");

export interface ScriptRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  live: LiveScripts;
}

export function createScriptRoutes(deps: ScriptRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const { live } = deps;

    /** Scripts are the team's: a client is told so (403) before anything is looked up. */
    async function forTeam(request: FastifyRequest, refs: Parameters<RequestAuthz["load"]>[0] = {}) {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const workspace = { kind: "workspace", id: repo.workspaceId } as const;
      const policy = await authz.load(refs);
      authz.assert(policy, workspace, "view_studio");
      const caller: ScriptCaller = {
        actor: authz.actor,
        audit: { actorUserId: actorUserId(authz.actor)!, ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
      };
      return { authz, repo, policy, workspace, caller, _perm: toPerm(authz.allowedActions(policy, workspace)) };
    }

    /** `gone` is the answer for one that is hidden from the caller, the same as for one that never was. */
    function assertView(policy: PolicyContext, resource: ResourceRef, gone: () => Error) {
      const decision = authorize(policy, resource, "view");
      if (!decision.allow) throw decision.status === 404 ? gone() : new AuthzDeniedError(decision);
    }

    async function forScript(request: FastifyRequest, scriptId: string, action: ResourceAction<"script">) {
      const team = await forTeam(request, { scriptIds: [scriptId] });
      assertScriptAllowed(team.policy, scriptId, action);
      return team;
    }

    const permOf = (authz: RequestAuthz, policy: PolicyContext, id: string) => toPerm(authz.allowedActions(policy, { kind: "script", id }));

    async function assertProject(authz: RequestAuthz, projectId: string | null | undefined) {
      if (!projectId) return;
      assertView(await authz.load({ projectIds: [projectId] }), { kind: "project", id: projectId }, projectGone);
    }

    app.get("/api/v1/workspace/scripts", { schema: { querystring: scriptsQuerySchema } }, async (request) => {
      const { authz, repo, policy, _perm } = await forTeam(request);
      const { projectId, status, search, archived, cursor, limit } = request.query;
      const paged = cursor !== undefined || limit !== undefined;
      const shown = archived ?? (paged ? "false" : undefined);
      const wanted = and(
        scriptViewCondition(policy),
        projectId === undefined ? undefined : eq(scripts.projectId, projectId),
        status === undefined ? undefined : eq(scripts.productionStatus, status),
        search === undefined ? undefined : or(ilike(scripts.title, containing(search)), ilike(scripts.plainText, containing(search))),
        shown === undefined ? undefined : shown === "true" ? isNotNull(scripts.archivedAt) : isNull(scripts.archivedAt),
      );
      if (!paged) {
        const all = await repo.select(scriptColumns).from(scripts).where(wanted).orderBy(desc(scripts.updatedAt));
        return { scripts: all, _perm };
      }

      const keys = keyset({
        list: "scripts", filters: { projectId, status, search, archived: shown }, sortBy: scripts.updatedAt, id: scripts.id, direction: "desc",
        limit: limit ?? DEFAULT_PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }),
      });
      const rows = await repo.select({ ...listColumns, cursorKey: keys.key }).from(scripts).where(and(wanted, keys.after)).orderBy(...keys.orderBy).limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.id);
      const each = await authz.load({ scriptIds: items.map((row) => row.id) });
      return { scripts: items.map((row) => ({ ...row, _perm: permOf(authz, each, row.id) })), nextCursor, _perm };
    });

    app.post("/api/v1/workspace/scripts", { schema: { body: createScriptSchema } }, async (request, reply) => {
      const { authz, repo, policy, workspace, caller } = await forTeam(request);
      authz.assert(policy, workspace, "create_script");
      await assertProject(authz, request.body.projectId);
      const created = await scriptCommands.create(repo, caller, request.body);
      return reply.status(201).send({ script: toScriptWire(created) });
    });

    app.get("/api/v1/workspace/scripts/:scriptId", { schema: { params: scriptParams } }, async (request) => {
      const { scriptId } = request.params;
      const { authz, repo, policy, _perm } = await forScript(request, scriptId, "view");
      const [[script], versions, said, approvals] = await Promise.all([
        repo.select(scriptColumns).from(scripts).where(eq(scripts.id, scriptId)).limit(1),
        repo.select(scriptVersionColumns).from(scriptVersions).where(eq(scriptVersions.scriptId, scriptId)).orderBy(desc(scriptVersions.versionNumber)),
        repo
          .select({
            id: comments.id,
            blockId: comments.scriptBlockId,
            authorUserId: comments.authorUserId,
            authorName: users.name,
            body: comments.plainText,
            resolvedAt: comments.resolvedAt,
            createdAt: comments.createdAt,
          })
          .from(comments)
          .innerJoin(users, eq(comments.authorUserId, users.id))
          // The team's, on the live draft. What was said about a published version is shown with that version.
          .where(and(eq(comments.scriptId, scriptId), isNull(comments.scriptVersionId), isNull(comments.deletedAt)))
          .orderBy(asc(comments.createdAt), asc(comments.id)),
        repo.select().from(scriptApprovals).where(eq(scriptApprovals.scriptId, scriptId)).orderBy(desc(scriptApprovals.createdAt)),
      ]);
      if (!script) throw scriptGone();
      return { script: { ...script, _perm: permOf(authz, policy, scriptId) }, versions, comments: said, approvals, _perm };
    });

    app.patch("/api/v1/workspace/scripts/:scriptId", { schema: { params: scriptParams, body: updateScriptSchema } }, async (request) => {
      const { scriptId } = request.params;
      const { authz, repo, caller } = await forScript(request, scriptId, "update");
      if (carriesScriptContent(request.body)) {
        throw new ApiHttpError(422, "SCRIPT_CONTENT_NOT_ACCEPTED", "A script's text is saved by the live editor only.");
      }
      const { projectId } = request.body;
      if (projectId) {
        // Where it is already is no question: the present web app sends it back with every change.
        const [now] = await repo.select({ projectId: scripts.projectId }).from(scripts).where(eq(scripts.id, scriptId));
        if (now?.projectId !== projectId) await assertProject(authz, projectId);
      }
      const { script, accessChanged } = await scriptCommands.update(repo, caller, scriptId, request.body);
      if (accessChanged) await live.accessChanged(repo.workspaceId, scriptId);
      return { script: toScriptWire(script) };
    });

    app.delete("/api/v1/workspace/scripts/:scriptId", { schema: { params: scriptParams, querystring: deleteScriptQuerySchema } }, async (request) => {
      const { scriptId } = request.params;
      const { repo, caller } = await forScript(request, scriptId, "delete");
      await scriptCommands.remove(repo, caller, scriptId, request.query.expectedRowVersion);
      await live.accessChanged(repo.workspaceId, scriptId);
      return { ok: true };
    });

    app.put("/api/v1/workspace/scripts/:scriptId/access", { schema: { params: scriptParams, body: scriptAccessSchema } }, async (request) => {
      const { scriptId } = request.params;
      const { repo, caller } = await forScript(request, scriptId, "manage_access");
      const { expectedRowVersion, ...access } = request.body;
      const script = await scriptCommands.setAccess(repo, caller, scriptId, access, expectedRowVersion);
      await live.accessChanged(repo.workspaceId, scriptId);
      return { script: toScriptWire(script) };
    });

    for (const action of ["archive", "unarchive"] as const) {
      app.post(`/api/v1/workspace/scripts/:scriptId/${action}`, { schema: { params: scriptParams, body: scriptRowVersionSchema } }, async (request) => {
        const { scriptId } = request.params;
        const { repo, caller } = await forScript(request, scriptId, action);
        const script = await scriptCommands.setArchived(repo, caller, scriptId, action === "archive", request.body.expectedRowVersion);
        await live.accessChanged(repo.workspaceId, scriptId);
        return { script: toScriptWire(script) };
      });
    }

    app.get("/api/v1/workspace/scripts/:scriptId/versions", { schema: { params: scriptParams, querystring: pageQuerySchema } }, async (request) => {
      const { scriptId } = request.params;
      const { repo } = await forScript(request, scriptId, "view");
      const { cursor, limit } = request.query;
      const keys = keyset({ list: "script-versions", filters: { scriptId }, sortBy: scriptVersions.createdAt, id: scriptVersions.id, direction: "desc", limit, ...(cursor === undefined ? {} : { cursor }) });
      const rows = await repo
        .select({ ...versionListColumns, cursorKey: keys.key })
        .from(scriptVersions)
        .leftJoin(users, eq(users.id, scriptVersions.createdByUserId))
        .where(and(eq(scriptVersions.scriptId, scriptId), keys.after))
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.id);
      return { versions: items, nextCursor };
    });

    app.post("/api/v1/workspace/scripts/:scriptId/versions", { schema: { params: scriptParams, body: createScriptVersionSchema } }, async (request, reply) => {
      const { scriptId } = request.params;
      const { repo, caller } = await forScript(request, scriptId, "publish_version");
      // Asked before the lock is taken: the live server stores under the same one.
      const snapshot = await live.read(scriptId);
      const version = await scriptCommands.publish(repo, caller, scriptId, { ...snapshot, ...request.body });
      return reply.status(201).send({ version: wireOf(scriptVersionColumns, version) });
    });

    app.post(
      "/api/v1/workspace/scripts/:scriptId/versions/:versionId/restore",
      { schema: { params: scriptParams.extend(versionParams.shape) } },
      async (request) => {
        const { scriptId, versionId } = request.params;
        const { repo, caller } = await forScript(request, scriptId, "update");
        const [version] = await repo.select({ id: scriptVersions.id }).from(scriptVersions).where(and(eq(scriptVersions.id, versionId), eq(scriptVersions.scriptId, scriptId))).limit(1);
        if (!version) throw versionGone();
        // Written to the row, a restore is lost to anyone who has the script open, so the live server does it.
        const { actorUserId, ipAddress = null, userAgent = null } = caller.audit;
        await live.restore({ scriptId, versionId, actorUserId, ipAddress, userAgent });
        const [script] = await repo.select(scriptColumns).from(scripts).where(eq(scripts.id, scriptId)).limit(1);
        if (!script) throw scriptGone();
        return { script };
      },
    );

    /** The versions, for a caller who may view each of them. */
    async function openVersions(request: FastifyRequest, ids: readonly string[]) {
      const { authz, repo, policy } = await forTeam(request, { scriptVersionIds: ids });
      for (const id of ids) assertView(policy, { kind: "script_version", id }, versionGone);
      const rows = await Promise.all(
        ids.map((id) =>
          repo
            .select({ ...versionListColumns, plainText: scriptVersions.plainText, content: scriptVersions.content })
            .from(scriptVersions)
            .leftJoin(users, eq(users.id, scriptVersions.createdByUserId))
            .where(eq(scriptVersions.id, id)),
        ),
      );
      const versions = rows.map(([version], at) => {
        if (!version) throw versionGone();
        return { ...version, content: version.content as ScriptBlock[] | null, _perm: toPerm(authz.allowedActions(policy, { kind: "script_version", id: ids[at]! })) };
      });
      return { authz, versions };
    }

    app.get("/api/v1/workspace/script-versions/:versionId", { schema: { params: versionParams } }, async (request) => {
      const { versionId } = request.params;
      const { authz, versions: [version] } = await openVersions(request, [versionId]);
      const [open, decisions] = await Promise.all([
        reviews.loadOpenRequestView(authz.repo, versionId, "script_version"),
        reviews.loadDecisions(authz.repo, versionId, "script_version"),
      ]);
      if (!open) return { version: { ...version, openRequest: null, decisions } };
      const policy = await authz.load({ requestIds: [open.id] });
      const _perm = toPerm(authz.allowedActions(policy, { kind: "review_request", id: open.id }), open.rowVersion);
      return { version: { ...version, openRequest: { ...open, _perm }, decisions } };
    });

    app.patch(
      "/api/v1/workspace/script-versions/:versionId/visibility",
      { schema: { params: versionParams, body: updateVideoVisibilitySchema } },
      async (request) => {
        const { versionId } = request.params;
        const { repo, policy, caller, authz } = await forTeam(request, { scriptVersionIds: [versionId] });
        const ref = { kind: "script_version", id: versionId } as const;
        assertView(policy, ref, versionGone);
        authz.assert(policy, ref, "set_client_visible");
        const { isClientVisible, expectedRowVersion } = request.body;
        return { version: await scriptCommands.setClientVisible(repo, caller, versionId, isClientVisible, expectedRowVersion) };
      },
    );

    app.get("/api/v1/workspace/script-versions/:versionId/diff", { schema: { params: versionParams, querystring: scriptDiffQuerySchema } }, async (request) => {
      const { versions: [after, before] } = await openVersions(request, [request.params.versionId, request.query.against]);
      if (after!.scriptId !== before!.scriptId) throw versionGone();
      const side = ({ id, versionNumber, label, createdAt }: NonNullable<typeof after>) => ({ id, versionNumber, label, createdAt });
      return { before: side(before!), after: side(after!), changes: diffScripts(before!, after!) };
    });

    app.post(
      "/api/v1/workspace/scripts/:scriptId/comments",
      {
        schema: {
          params: z.object({ scriptId: z.string().min(1) }),
          body: createScriptCommentSchema,
        },
      },
      async (request, reply) => {
        const { scriptId } = request.params;
        const { authz, repo, caller } = await forScript(request, scriptId, "comment_internal");

        const { name } = authz.signedIn!.user;
        const { comment } = await createComment(repo, {
          subject: { kind: "script", id: scriptId, blockId: request.body.blockId },
          author: { kind: "staff", userId: caller.audit.actorUserId, mayChooseAudience: false },
          body: request.body.body,
        });
        const { id, workspaceId, scriptBlockId, authorUserId, plainText, resolvedAt, createdAt } = comment;
        // As the web already knows it. Who resolved one is in the history (`comment.resolved`).
        const wire = { id, workspaceId, scriptId, blockId: scriptBlockId, authorUserId, body: plainText, resolvedAt, resolvedByUserId: null, createdAt };
        return reply.status(201).send({ comment: { ...wire, authorName: name } });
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
        const { scriptId, commentId } = request.params;
        const { authz, repo, caller } = await forScript(request, scriptId, "comment_internal");
        const policy = await authz.load({ commentIds: [commentId] });
        const comment = policy.comments.get(commentId);
        // The draft's own: one on a published version belongs to that version's page.
        if (comment?.scriptId !== scriptId || comment.scriptVersionId !== null) throw commentGone();
        assertView(policy, { kind: "comment", id: commentId }, commentGone);
        authz.assert(policy, { kind: "comment", id: commentId }, "resolve");
        await setCommentResolved(repo, { commentId, resolved: true, audit: caller.audit });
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
        const { authz, repo, policy, workspace, caller } = await forTeam(request, { scriptIds: [request.params.scriptId] });
        authz.assert(policy, workspace, "approve_script");
        assertScriptAllowed(policy, request.params.scriptId, "view");
        const { workspaceId } = repo;
        const { actorUserId: userId } = caller.audit;
        const [script] = await repo.select().from(scripts).where(eq(scripts.id, request.params.scriptId)).limit(1);
        if (!script) throw scriptGone();

        const nextStatus =
          request.body.decision === "approved" ? "approved" : "draft";

        const updated = await repo.transaction(async (tx) => {
          await scriptCommands.assertApprovedByHand(tx, script.id);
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
        const { authz, repo, policy, workspace, caller } = await forTeam(request, { scriptIds: [request.params.scriptId] });
        authz.assert(policy, workspace, "manage_projects");
        assertScriptAllowed(policy, request.params.scriptId, "convert");
        const { workspaceId } = repo;
        const { actorUserId: userId } = caller.audit;
        const [script] = await repo.select().from(scripts).where(eq(scripts.id, request.params.scriptId)).limit(1);
        if (!script) throw scriptGone();

        // A8: idempotent through the script itself, not the outbox. The script row is
        // locked first, so two concurrent converts cannot both create a project; a
        // converted script returns its project, whatever key the retry carries.
        const result = await repo.transaction(async (tx) => {
          const [locked] = await tx
            .select()
            .from(scripts)
            .where(and(eq(scripts.id, script.id), isNull(scripts.deletedAt)))
            .limit(1)
            .for("update");
          if (!locked) throw scriptGone();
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

          await scriptCommands.assertMayMove(tx, locked);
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

          const converted = await tx.updateVersioned(scripts, {
            id: script.id,
            expectedRowVersion: locked.rowVersion,
            set: { convertedProjectId: projectId, projectId, updatedAt: new Date() },
          });
          await appendEvent(tx, {
            type: "script.converted",
            aggregate: { id: script.id, seq: converted.eventSeq },
            actor: eventActorOf(caller.audit),
            payload: { scriptId: script.id, projectId },
          });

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
        if (!replay) await live.accessChanged(workspaceId, script.id);
        return reply.status(replay ? 200 : 201).send(body);
      },
    );
  };
}
