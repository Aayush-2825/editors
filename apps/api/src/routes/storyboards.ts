/**
 * The live storyboard (STORYBOARDS-PLAN §5). The team's alone: a client or guest is shown a
 * published version of it, on other routes.
 */
import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, storyboardViewCondition, toPerm, type PolicyContext } from "@repo/authz";
import { and, asc, eq, inArray, isNotNull, isNull, keyset, storyboardFrames, storyboardImages, storyboards, textId, type Database, type ScopedRepository } from "@repo/db";
import { getQuantizedPresignTtl, type StorageClient } from "@repo/storage";
import {
  createFrameSchema,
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
import { assertStoryboardAllowed, storyboardCommands, storyboardGone, type FrameRow, type ImageRow, type StoryboardCaller, type StoryboardRow } from "../commands/storyboards.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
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
  };
}
