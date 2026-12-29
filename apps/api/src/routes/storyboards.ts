/**
 * The live storyboard (STORYBOARDS-PLAN §5). The team's alone: a client or guest is shown a
 * published version of it, on other routes.
 */
import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, clientStoryboardVersionCondition, outsideCommentCondition, storyboardViewCondition, toPerm, type PolicyContext } from "@repo/authz";
import {
  and, asc, latestShownStoryboardVersion, comments, eq, inArray, isNotNull, isNull, keyset, gt, scripts, storyboardExports, tasks, storyboardFrames, storyboardImages, storyboards, storyboardVersionFrames,
  storyboardVersions, textId, users, type Database, type ScopedRepository,
} from "@repo/db";
import { getQuantizedPresignTtl, type StorageClient } from "@repo/storage";
import {
  createFrameSchema,
  createStoryboardCommentSchema,
  createStoryboardExportSchema,
  toCsvString,
  frameLinksSchema,
  frameTaskSchema,
  pageQuerySchema,
  publishStoryboardSchema,
  updateDownloadAccessSchema,
  updateVideoVisibilitySchema,
  createStoryboardImageSchema,
  createStoryboardSchema,
  reorderFrameSchema,
  storyboardDeleteQuerySchema,
  storyboardRowVersionSchema,
  storyboardsQuerySchema,
  updateFrameSchema,
  updateStoryboardSchema,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { assertStoryboardAllowed, storyboardCommands, storyboardGone, storyboardVersionGone, type FrameRow, type ImageRow, type VersionRow, type StoryboardCaller, type StoryboardRow } from "../commands/storyboards.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { orderKeyAtEnd } from "../lib/order-keys.js";
import { createComment } from "../commands/comments.js";
import { storyboardExportWire, outsideStoryboardComments, outsideStoryboardVersion, outsideStoryboardVersions } from "../lib/outside-storyboards.js";
import { reviews } from "../commands/reviews.js";
import { ensureWorkspaceWorkflowStatuses } from "../services/workflow-service.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { AuthzDeniedError, requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";

export interface StoryboardRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient;
}

const boardParams = z.object({ storyboardId: z.string().min(1) });
const frameParams = boardParams.extend({ frameId: z.string().min(1) });
const versionParams = z.object({ versionId: z.string().min(1) });
const imageParams = boardParams.extend({ imageId: z.string().min(1) });
const projectParams = z.object({ projectId: z.string().min(1) });

const toBoardWire = ({ id, projectId, deliverableId, title, status, currentVersionId, aspectRatio, createdById, archivedAt, rowVersion, createdAt, updatedAt }: StoryboardRow) =>
  ({ id, projectId, deliverableId, title, status, currentVersionId, aspectRatio, createdById, archivedAt, rowVersion, createdAt, updatedAt });
/** The order is the array's; the key is the server's business. */
const toFrameWire = ({ id, shotNumber, caption, notes, durationMs, imageId, scriptId, scriptBlockId, taskId, deliverableId, rowVersion }: FrameRow) =>
  ({ id, shotNumber, caption, notes, durationMs, imageId, scriptId, scriptBlockId, taskId, deliverableId, rowVersion });

/** The renditions only: the upload as it came still carries its camera's metadata, and is never handed out. */
async function imageWire({ id, status, width, height, displayObjectKey, thumbObjectKey }: ImageRow, storage: StorageClient | undefined) {
  const signed = async (key: string | null) => (key && storage ? storage.presignGetObject(key, getQuantizedPresignTtl()) : null);
  return { id, status, width, height, displayUrl: await signed(displayObjectKey), thumbUrl: await signed(thumbObjectKey) };
}

/** Frames as answered, each with its image. One query for all of them. */
async function framesWire(repo: ScopedRepository, frames: readonly FrameRow[], storage: StorageClient | undefined) {
  const ids = frames.map((frame) => frame.imageId).filter((id) => id !== null);
  const rows = ids.length === 0 ? [] : await repo.select().from(storyboardImages).where(inArray(storyboardImages.id, ids));
  const images = new Map(await Promise.all(rows.map(async (row) => [row.id, await imageWire(row, storage)] as const)));
  return frames.map((frame) => ({ ...toFrameWire(frame), image: (frame.imageId && images.get(frame.imageId)) || null }));
}

const exportGone = () => new ApiHttpError(404, "EXPORT_NOT_FOUND", "Export not found.");

const toVersionWire = ({ id, storyboardId, versionNumber, title, aspectRatio, label, reviewStatus, isClientVisible, clientDownloadEnabled, publishedById, rowVersion, createdAt }: VersionRow) =>
  ({ id, storyboardId, versionNumber, title, aspectRatio, label, reviewStatus, isClientVisible, clientDownloadEnabled, publishedById, rowVersion, createdAt });
const toCommentWire = (row: typeof comments.$inferSelect, authorName: string | null) => ({
  id: row.id,
  storyboardVersionId: row.storyboardVersionId,
  frameId: row.storyboardFrameId,
  parentId: row.parentId,
  authorUserId: row.authorUserId,
  authorName,
  authorDisplayName: authorName ?? row.guestName ?? "Reviewer",
  body: row.plainText,
  visibility: row.audience,
  resolvedAt: row.resolvedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export function createStoryboardRoutes(deps: StoryboardRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    /** A client is told boards are the team's (403) before anything is looked up. */
    async function forTeam(request: FastifyRequest, refs: Parameters<RequestAuthz["load"]>[0] = {}) {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const policy = await authz.load(refs);
      authz.assert(policy, { kind: "workspace", id: repo.workspaceId }, "view_studio");
      const caller: StoryboardCaller = {
        actor: authz.actor,
        audit: { actorUserId: actorUserId(authz.actor)!, ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
      };
      return { authz, repo, policy, caller };
    }

    async function forBoard(request: FastifyRequest, storyboardId: string, action: Parameters<typeof assertStoryboardAllowed>[2]) {
      const team = await forTeam(request, { storyboardIds: [storyboardId] });
      assertStoryboardAllowed(team.policy, storyboardId, action);
      return team;
    }

    const permOf = (authz: RequestAuthz, policy: PolicyContext, id: string, rowVersion: number) =>
      toPerm(authz.allowedActions(policy, { kind: "storyboard", id }), rowVersion);

    async function forProject(request: FastifyRequest, projectId: string) {
      const team = await forTeam(request, { projectIds: [projectId] });
      const project = { kind: "project", id: projectId } as const;
      const view = authorize(team.policy, project, "view");
      if (!view.allow) throw view.status === 404 ? new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.") : new AuthzDeniedError(view);
      const create = authorize(team.policy, project, "create_storyboard");
      // Frozen: the `_perm` of a project does not speak of boards, so their list does.
      const _perm = { actions: create.allow ? (["create_storyboard"] as const) : [] };
      return { ...team, _perm };
    }

    app.get("/api/v1/workspace/projects/:projectId/storyboards", { schema: { params: projectParams, querystring: storyboardsQuerySchema } }, async (request) => {
      const { projectId } = request.params;
      const { authz, repo, policy, _perm } = await forProject(request, projectId);
      const { archived, cursor, limit } = request.query;
      const keys = keyset({
        list: "storyboards", filters: { projectId, archived }, sortBy: storyboards.updatedAt, id: storyboards.id, direction: "desc",
        limit, ...(cursor === undefined ? {} : { cursor }),
      });
      const rows = await repo
        .select({ board: storyboards, cursorKey: keys.key, id: storyboards.id })
        .from(storyboards)
        .where(
          and(
            storyboardViewCondition(policy),
            eq(storyboards.projectId, projectId),
            archived === "true" ? isNotNull(storyboards.archivedAt) : isNull(storyboards.archivedAt),
            keys.after,
          ),
        )
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.id);
      const each = await authz.load({ storyboardIds: items.map((row) => row.id) });
      return { storyboards: items.map(({ board }) => ({ ...toBoardWire(board), _perm: permOf(authz, each, board.id, board.rowVersion) })), nextCursor, _perm };
    });

    app.post("/api/v1/workspace/projects/:projectId/storyboards", { schema: { params: projectParams, body: createStoryboardSchema } }, async (request, reply) => {
      const { projectId } = request.params;
      const { authz, repo, policy, caller } = await forProject(request, projectId);
      authz.assert(policy, { kind: "project", id: projectId }, "create_storyboard");
      const created = await storyboardCommands.create(repo, caller, projectId, request.body);
      return reply.status(201).send({ storyboard: toBoardWire(created) });
    });

    app.get("/api/v1/workspace/storyboards/:storyboardId", { schema: { params: boardParams } }, async (request) => {
      const { storyboardId } = request.params;
      const { authz, repo, policy } = await forBoard(request, storyboardId, "view");
      const [board] = await repo.select().from(storyboards).where(eq(storyboards.id, storyboardId)).limit(1);
      if (!board) throw storyboardGone();
      return { storyboard: { ...toBoardWire(board), _perm: permOf(authz, policy, storyboardId, board.rowVersion) } };
    });

    app.patch("/api/v1/workspace/storyboards/:storyboardId", { schema: { params: boardParams, body: updateStoryboardSchema } }, async (request) => {
      const { storyboardId } = request.params;
      const { repo, caller } = await forBoard(request, storyboardId, "update");
      return { storyboard: toBoardWire(await storyboardCommands.update(repo, caller, storyboardId, request.body)) };
    });

    app.delete("/api/v1/workspace/storyboards/:storyboardId", { schema: { params: boardParams, querystring: storyboardDeleteQuerySchema } }, async (request) => {
      const { storyboardId } = request.params;
      const { repo, caller } = await forBoard(request, storyboardId, "delete");
      await storyboardCommands.remove(repo, caller, storyboardId, request.query.expectedRowVersion);
      return { ok: true };
    });

    for (const action of ["archive", "unarchive"] as const) {
      app.post(`/api/v1/workspace/storyboards/:storyboardId/${action}`, { schema: { params: boardParams, body: storyboardRowVersionSchema } }, async (request) => {
        const { storyboardId } = request.params;
        const { repo, caller } = await forBoard(request, storyboardId, action);
        const board = await storyboardCommands.setArchived(repo, caller, storyboardId, action === "archive", request.body.expectedRowVersion);
        return { storyboard: toBoardWire(board) };
      });
    }

    const storageOrNone = () => {
      if (!deps.storage) throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Object storage client is not configured.");
      return deps.storage;
    };

    app.post("/api/v1/workspace/storyboards/:storyboardId/images", { schema: { params: boardParams, body: createStoryboardImageSchema } }, async (request, reply) => {
      const { storyboardId } = request.params;
      const { repo, caller } = await forBoard(request, storyboardId, "update");
      const storage = storageOrNone();
      const image = await storyboardCommands.startImage(repo, caller, storyboardId, request.body);
      const uploadUrl = await storage.presignPutObject(image.originalObjectKey, request.body.contentType, image.sizeBytes);
      return reply.status(201).send({ image: await imageWire(image, storage), uploadUrl });
    });

    app.post("/api/v1/workspace/storyboards/:storyboardId/images/:imageId/complete", { schema: { params: imageParams } }, async (request) => {
      const { storyboardId, imageId } = request.params;
      const { repo, caller } = await forBoard(request, storyboardId, "update");
      const storage = storageOrNone();
      // Asked before the transaction, so no lock waits on object storage. A missing object is rejected below.
      const [image] = await repo
        .select({ key: storyboardImages.originalObjectKey })
        .from(storyboardImages)
        .where(and(eq(storyboardImages.id, imageId), eq(storyboardImages.storyboardId, storyboardId)));
      const stored = image ? await storage.headObject(image.key).then((head) => head.contentLength, () => null) : null;
      return { image: await imageWire(await storyboardCommands.completeImage(repo, caller, storyboardId, imageId, stored), storage) };
    });

    app.get("/api/v1/workspace/storyboards/:storyboardId/frames", { schema: { params: boardParams } }, async (request) => {
      const { storyboardId } = request.params;
      const { repo } = await forBoard(request, storyboardId, "view");
      // All of them: a board holds at most 300.
      const frames = await repo
        .select()
        .from(storyboardFrames)
        .where(and(eq(storyboardFrames.storyboardId, storyboardId), isNull(storyboardFrames.deletedAt)))
        .orderBy(asc(storyboardFrames.position), asc(textId(storyboardFrames.id)));
      return { frames: await framesWire(repo, frames, deps.storage) };
    });

    app.post("/api/v1/workspace/storyboards/:storyboardId/frames", { schema: { params: boardParams, body: createFrameSchema } }, async (request, reply) => {
      const { storyboardId } = request.params;
      const { repo, caller } = await forBoard(request, storyboardId, "update");
      const [frame] = await framesWire(repo, [await storyboardCommands.addFrame(repo, caller, storyboardId, request.body)], deps.storage);
      return reply.status(201).send({ frame });
    });

    app.patch("/api/v1/workspace/storyboards/:storyboardId/frames/:frameId", { schema: { params: frameParams, body: updateFrameSchema } }, async (request) => {
      const { storyboardId, frameId } = request.params;
      const { repo, caller } = await forBoard(request, storyboardId, "update");
      const [frame] = await framesWire(repo, [await storyboardCommands.updateFrame(repo, caller, storyboardId, frameId, request.body)], deps.storage);
      return { frame };
    });

    app.delete("/api/v1/workspace/storyboards/:storyboardId/frames/:frameId", { schema: { params: frameParams, querystring: storyboardDeleteQuerySchema } }, async (request) => {
      const { storyboardId, frameId } = request.params;
      const { repo, caller } = await forBoard(request, storyboardId, "update");
      await storyboardCommands.removeFrame(repo, caller, storyboardId, frameId, request.query.expectedRowVersion);
      return { ok: true };
    });

    app.post("/api/v1/workspace/storyboards/:storyboardId/frames/:frameId/reorder", { schema: { params: frameParams, body: reorderFrameSchema } }, async (request) => {
      const { storyboardId, frameId } = request.params;
      const { repo, caller } = await forBoard(request, storyboardId, "update");
      const [frame] = await framesWire(repo, [await storyboardCommands.moveFrame(repo, caller, storyboardId, frameId, request.body)], deps.storage);
      return { frame };
    });
    app.put("/api/v1/workspace/storyboards/:storyboardId/frames/:frameId/links", { schema: { params: frameParams, body: frameLinksSchema } }, async (request) => {
      const { storyboardId, frameId } = request.params;
      const { repo, caller } = await forBoard(request, storyboardId, "update");
      const [frame] = await framesWire(repo, [await storyboardCommands.setLinks(repo, caller, storyboardId, frameId, request.body)], deps.storage);
      return { frame };
    });

    app.post("/api/v1/workspace/storyboards/:storyboardId/frames/:frameId/task", { schema: { params: frameParams, body: frameTaskSchema } }, async (request, reply) => {
      const { storyboardId, frameId } = request.params;
      const { repo, caller } = await forBoard(request, storyboardId, "update");
      const statuses = await ensureWorkspaceWorkflowStatuses(repo);
      const status = statuses.find((each) => each.isDefault) ?? statuses[0];
      if (!status) throw new ApiHttpError(404, "STATUS_NOT_FOUND", "Workflow status not found in this workspace.");
      const place = { statusId: status.id, position: await orderKeyAtEnd(repo, status.id) };
      const made = await storyboardCommands.createTask(repo, caller, storyboardId, frameId, request.body.expectedRowVersion, place);
      const [frame] = await framesWire(repo, [made.frame], deps.storage);
      return reply.status(made.created ? 201 : 200).send({ frame, taskId: made.taskId });
    });

    /** A version as the team reads it; a client is shown published ones on the portal's routes. */
    async function forVersion(request: FastifyRequest, versionId: string) {
      const team = await forTeam(request, { storyboardVersionIds: [versionId] });
      const ref = { kind: "storyboard_version", id: versionId } as const;
      const view = authorize(team.policy, ref, "view");
      if (!view.allow) throw view.status === 404 ? storyboardVersionGone() : new AuthzDeniedError(view);
      return { ...team, ref };
    }

    const versionPerm = (authz: RequestAuthz, policy: PolicyContext, id: string, rowVersion: number) =>
      toPerm(authz.allowedActions(policy, { kind: "storyboard_version", id }), rowVersion);

    app.post("/api/v1/workspace/storyboards/:storyboardId/versions", { schema: { params: boardParams, body: publishStoryboardSchema } }, async (request, reply) => {
      const { storyboardId } = request.params;
      const { repo, caller } = await forBoard(request, storyboardId, "publish_version");
      return reply.status(201).send({ version: toVersionWire(await storyboardCommands.publish(repo, caller, storyboardId, request.body)) });
    });

    app.get("/api/v1/workspace/storyboards/:storyboardId/versions", { schema: { params: boardParams, querystring: pageQuerySchema } }, async (request) => {
      const { storyboardId } = request.params;
      const { authz, repo } = await forBoard(request, storyboardId, "view");
      const keys = keyset({ list: "storyboard-versions", filters: { storyboardId }, sortBy: storyboardVersions.createdAt, id: storyboardVersions.id, direction: "desc", ...request.query });
      const rows = await repo
        .select({ version: storyboardVersions, cursorKey: keys.key })
        .from(storyboardVersions)
        .where(and(eq(storyboardVersions.storyboardId, storyboardId), keys.after))
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.version.id);
      const policy = await authz.load({ storyboardVersionIds: items.map((row) => row.version.id) });
      return { versions: items.map(({ version }) => ({ ...toVersionWire(version), _perm: versionPerm(authz, policy, version.id, version.rowVersion) })), nextCursor };
    });

    app.get("/api/v1/workspace/storyboard-versions/:versionId", { schema: { params: versionParams } }, async (request) => {
      const { versionId } = request.params;
      const { authz, repo, policy } = await forVersion(request, versionId);
      const [version] = await repo.select().from(storyboardVersions).where(eq(storyboardVersions.id, versionId));
      if (!version) throw storyboardVersionGone();
      const frames = await repo
        .select()
        .from(storyboardVersionFrames)
        .where(eq(storyboardVersionFrames.storyboardVersionId, versionId))
        .orderBy(asc(storyboardVersionFrames.ordinal));
      const ids = frames.map((frame) => frame.imageId).filter((id) => id !== null);
      const rows = ids.length === 0 ? [] : await repo.select().from(storyboardImages).where(inArray(storyboardImages.id, ids));
      const images = new Map(await Promise.all(rows.map(async (row) => [row.id, await imageWire(row, deps.storage)] as const)));
      const [open, decisions] = await Promise.all([
        reviews.loadOpenRequestView(repo, versionId, "storyboard_version"),
        reviews.loadDecisions(repo, versionId, "storyboard_version"),
      ]);
      let openRequest = null;
      if (open) {
        const requests = await authz.load({ requestIds: [open.id] });
        openRequest = { ...open, _perm: toPerm(authz.allowedActions(requests, { kind: "review_request", id: open.id }), open.rowVersion) };
      }
      return {
        version: { ...toVersionWire(version), openRequest, decisions, _perm: versionPerm(authz, policy, versionId, version.rowVersion) },
        frames: frames.map(({ frameId, shotNumber, caption, durationMs, imageId, scriptId, scriptBlockId, taskId, deliverableId }) => ({
          id: frameId, shotNumber, caption, durationMs, scriptId, scriptBlockId, taskId, deliverableId, image: (imageId && images.get(imageId)) || null,
        })),
      };
    });

    for (const [path, action, body] of [
      ["visibility", "set_client_visible", updateVideoVisibilitySchema],
      ["download-access", "set_download_access", updateDownloadAccessSchema],
    ] as const) {
      app.patch(`/api/v1/workspace/storyboard-versions/:versionId/${path}`, { schema: { params: versionParams, body } }, async (request) => {
        const { versionId } = request.params;
        const { authz, repo, policy, caller, ref } = await forVersion(request, versionId);
        authz.assert(policy, ref, action);
        const sent = request.body as { isClientVisible?: boolean; clientDownloadEnabled?: boolean; expectedRowVersion: number };
        const value = (action === "set_client_visible" ? sent.isClientVisible : sent.clientDownloadEnabled)!;
        const version = await storyboardCommands.setVersionSwitch(repo, caller, versionId, { action, value, expectedRowVersion: sent.expectedRowVersion });
        return { version: toVersionWire(version) };
      });
    }

    /** One page of a board's draft notes, or of one version's. A deleted one is not shown to the team. */
    async function notesPage(authz: RequestAuthz, repo: ScopedRepository, on: { storyboardId: string } | { versionId: string }, page: { cursor?: string; limit?: number }) {
      const keys = keyset({ list: "storyboard-comments", filters: on, sortBy: comments.createdAt, id: comments.id, direction: "asc", ...page } as Parameters<typeof keyset>[0]);
      const rows = await repo
        .select({ comment: comments, authorName: users.name, cursorKey: keys.key })
        .from(comments)
        .leftJoin(users, eq(users.id, comments.authorUserId))
        .where(
          and(
            "versionId" in on ? eq(comments.storyboardVersionId, on.versionId) : and(eq(comments.storyboardId, on.storyboardId), isNull(comments.storyboardVersionId)),
            isNull(comments.deletedAt),
            keys.after,
          ),
        )
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.comment.id);
      const policy = await authz.load({ commentIds: items.map((row) => row.comment.id) });
      return {
        comments: items
          .filter(({ comment }) => authorize(policy, { kind: "comment", id: comment.id }, "view").allow)
          .map(({ comment, authorName }) => ({ ...toCommentWire(comment, authorName), _perm: toPerm(authz.allowedActions(policy, { kind: "comment", id: comment.id })) })),
        nextCursor,
      };
    }

    app.get("/api/v1/workspace/storyboards/:storyboardId/comments", { schema: { params: boardParams, querystring: pageQuerySchema } }, async (request) => {
      const { storyboardId } = request.params;
      const { authz, repo } = await forBoard(request, storyboardId, "view");
      return notesPage(authz, repo, { storyboardId }, request.query);
    });

    app.post("/api/v1/workspace/storyboards/:storyboardId/comments", { schema: { params: boardParams, body: createStoryboardCommentSchema } }, async (request, reply) => {
      const { storyboardId } = request.params;
      const { authz, repo, caller } = await forBoard(request, storyboardId, "comment_internal");
      const { body, parentId, visibility, frameId = null } = request.body;
      if (visibility === "client") throw new ApiHttpError(422, "CLIENT_COMMENT_NEEDS_VERSION", "Publish a version the client can see first.");
      const { comment } = await createComment(repo, {
        subject: { kind: "storyboard", id: storyboardId, frameId },
        author: { kind: "staff", userId: caller.audit.actorUserId, mayChooseAudience: false },
        body,
        parentId,
      });
      return reply.status(201).send({ comment: toCommentWire(comment, authz.signedIn!.user.name) });
    });

    /** A version whose notes the caller, of the team or the client, may read or add to. */
    async function forNotes(request: FastifyRequest, versionId: string, action: "view" | "comment") {
      const authz = await requireRequestAuthz(deps, request);
      const ref = { kind: "storyboard_version", id: versionId } as const;
      const policy = await authz.load({ storyboardVersionIds: [versionId] });
      const view = authorize(policy, ref, "view");
      if (!view.allow) throw view.status === 404 ? storyboardVersionGone() : new AuthzDeniedError(view);
      authz.assert(policy, ref, action);
      return { authz, repo: authz.repo, policy, ref };
    }

    /** The frames a client is given of a version. */
    const shownFrames = async (authz: RequestAuthz, versionId: string) => (await outsideStoryboardVersion(authz, versionId, undefined))?.frames ?? [];

    app.get("/api/v1/workspace/storyboard-versions/:versionId/comments", { schema: { params: versionParams, querystring: pageQuerySchema } }, async (request) => {
      const { versionId } = request.params;
      const { authz, repo, policy, ref } = await forNotes(request, versionId, "view");
      if (authz.actor.kind !== "client") return notesPage(authz, repo, { versionId }, request.query);
      const keys = keyset({ list: "storyboard-comments", filters: { versionId }, sortBy: comments.createdAt, id: comments.id, direction: "asc", ...request.query });
      const rows = await repo
        .select({ id: comments.id, cursorKey: keys.key })
        .from(comments)
        .where(and(eq(comments.storyboardVersionId, versionId), eq(comments.audience, "client"), outsideCommentCondition(policy, ref), keys.after))
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.id);
      return { comments: await outsideStoryboardComments(authz, items.map((row) => row.id), await shownFrames(authz, versionId)), nextCursor };
    });

    app.post("/api/v1/workspace/storyboard-versions/:versionId/comments", { schema: { params: versionParams, body: createStoryboardCommentSchema } }, async (request, reply) => {
      const { versionId } = request.params;
      const { authz, repo, policy, ref } = await forNotes(request, versionId, "comment");
      const { body, parentId, visibility, frameId = null } = request.body;
      const userId = actorUserId(authz.actor)!;
      const forClient = authz.actor.kind === "client";
      const { comment } = await createComment(repo, {
        subject: { kind: "storyboard_version", id: versionId, storyboardId: policy.storyboardVersions.get(versionId)!.storyboardId, frameId },
        author: forClient ? { kind: "client", userId } : { kind: "staff", userId, mayChooseAudience: authorize(policy, ref, "comment_client").allow },
        body,
        parentId,
        requestedAudience: visibility,
      });
      if (forClient) return reply.status(201).send({ comment: (await outsideStoryboardComments(authz, [comment.id], await shownFrames(authz, versionId)))[0] });
      return reply.status(201).send({ comment: toCommentWire(comment, authz.signedIn!.user.name) });
    });

    // The client's own list: each board at the newest version they may open. Staff have the project's list.
    app.get("/api/v1/workspace/portal/storyboards", { schema: { querystring: pageQuerySchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo, actor } = authz;
      const scope = await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "view");
      if (actor.kind !== "client") return { storyboards: [], nextCursor: null };
      const keys = keyset({ list: "portal-storyboards", sortBy: storyboardVersions.createdAt, id: storyboardVersions.id, direction: "desc", ...request.query });
      const rows = await repo
        .select({ id: storyboardVersions.id, projectId: storyboards.projectId, cursorKey: keys.key })
        .from(storyboardVersions)
        .innerJoin(storyboards, eq(storyboards.id, storyboardVersions.storyboardId))
        .where(and(clientStoryboardVersionCondition(scope), latestShownStoryboardVersion(), keys.after))
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.id);
      const { versions, projectOf } = await outsideStoryboardVersions(authz, items.map((row) => row.id), [...new Set(items.map((row) => row.projectId))]);
      return {
        storyboards: versions.map(({ id, title, projectId, versionNumber, reviewStatus, publishedAt }) => ({ id, title, project: projectOf(projectId), versionNumber, reviewStatus, publishedAt })),
        nextCursor,
      };
    });

    app.get("/api/v1/workspace/portal/storyboard-versions/:versionId", { schema: { params: versionParams } }, async (request) => {
      const { versionId } = request.params;
      const authz = await requireRequestAuthz(deps, request);
      await authz.authorize({ kind: "workspace", id: authz.repo.workspaceId }, "view");
      // The team reads a version on its own route.
      if (authz.actor.kind !== "client") throw storyboardVersionGone();
      const version = await outsideStoryboardVersion(authz, versionId, deps.storage);
      if (!version) throw storyboardVersionGone();
      // The export route is asked by board, so its id comes exactly while that route would take them.
      if (!version._perm.actions.includes("download")) return { version };
      const policy = await authz.load({ storyboardVersionIds: [versionId] });
      return { version: { ...version, storyboardId: policy.storyboardVersions.get(versionId)!.storyboardId } };
    });

    /**
     * Whether the caller may take this version of this board out as a file: the team by the board,
     * a client by the version and its download switch.
     */
    async function forExport(request: FastifyRequest, storyboardId: string, versionId: string) {
      const authz = await requireRequestAuthz(deps, request);
      const ref = { kind: "storyboard_version", id: versionId } as const;
      const policy = await authz.load({ storyboardIds: [storyboardId], storyboardVersionIds: [versionId] });
      const forClient = authz.actor.kind === "client";
      if (!forClient) authz.assert(policy, { kind: "workspace", id: authz.repo.workspaceId }, "view_studio");
      const view = authorize(policy, ref, "view");
      if (!view.allow) throw view.status === 404 ? storyboardVersionGone() : new AuthzDeniedError(view);
      if (policy.storyboardVersions.get(versionId)!.storyboardId !== storyboardId) throw storyboardVersionGone();
      if (forClient) authz.assert(policy, ref, "download");
      else authz.assert(policy, { kind: "storyboard", id: storyboardId }, "export");
      const caller: StoryboardCaller = {
        actor: authz.actor,
        audit: { actorUserId: actorUserId(authz.actor)!, ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
      };
      return { authz, repo: authz.repo, caller, forClient };
    }

    app.post("/api/v1/workspace/storyboards/:storyboardId/exports", { schema: { params: boardParams, body: createStoryboardExportSchema }, config: { rateLimit: { max: 30, timeWindow: 60_000 } } }, async (request, reply) => {
      const { storyboardId } = request.params;
      const { versionId, layout, audience } = request.body;
      const { repo, caller, forClient } = await forExport(request, storyboardId, versionId);
      const made = await storyboardCommands.requestExport(repo, caller, { storyboardId, versionId, layout, audience: forClient ? "client" : (audience ?? "internal") });
      return reply.status(202).send({ export: await storyboardExportWire(made, deps.storage) });
    });

    // Only whoever asked for it, and only while they could still ask.
    app.get("/api/v1/workspace/storyboard-exports/:exportId", { schema: { params: z.object({ exportId: z.string().min(1) }) } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      await authz.authorize({ kind: "workspace", id: authz.repo.workspaceId }, "view");
      const [row] = await authz.repo
        .select()
        .from(storyboardExports)
        .where(and(eq(storyboardExports.id, request.params.exportId), eq(storyboardExports.requestedById, actorUserId(authz.actor)!), gt(storyboardExports.expiresAt, new Date())));
      if (!row) throw exportGone();
      await forExport(request, row.storyboardId, row.storyboardVersionId);
      return { export: await storyboardExportWire(row, deps.storage) };
    });

    // The live frames as a shot list, the team's alone: it carries the notes.
    app.get("/api/v1/workspace/storyboards/:storyboardId/shot-list.csv", { schema: { params: boardParams } }, async (request, reply) => {
      const { storyboardId } = request.params;
      const { authz, repo, caller } = await forBoard(request, storyboardId, "export");
      const rows = await repo
        .select({ frame: storyboardFrames, taskTitle: tasks.title, scriptTitle: scripts.title })
        .from(storyboardFrames)
        .leftJoin(tasks, eq(tasks.id, storyboardFrames.taskId))
        .leftJoin(scripts, eq(scripts.id, storyboardFrames.scriptId))
        .where(and(eq(storyboardFrames.storyboardId, storyboardId), isNull(storyboardFrames.deletedAt)))
        .orderBy(asc(storyboardFrames.position), asc(textId(storyboardFrames.id)));
      // A linked script or task is named only to someone who may open it.
      const policy = await authz.load({
        scriptIds: rows.flatMap((row) => row.frame.scriptId ?? []),
        taskIds: rows.flatMap((row) => row.frame.taskId ?? []),
      });
      const named = (kind: "script" | "task", id: string | null, title: string | null) => (id && authorize(policy, { kind, id }, "view").allow ? (title ?? "") : "");
      await storyboardCommands.noteShotList(repo, caller, storyboardId);
      const csv = toCsvString(
        ["Shot", "Caption", "Duration (s)", "Script", "Task", "Notes"],
        rows.map(({ frame, taskTitle, scriptTitle }) => [
          frame.shotNumber,
          frame.caption,
          frame.durationMs === null ? "" : frame.durationMs / 1000,
          named("script", frame.scriptId, scriptTitle),
          named("task", frame.taskId, taskTitle),
          frame.notes,
        ]),
      );
      return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", 'attachment; filename="shot-list.csv"').header("cache-control", "private, no-store").send(csv);
    });
  };
}
