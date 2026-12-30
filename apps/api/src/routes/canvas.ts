/**
 * The canvas of a project (CANVAS-MODE-PLAN §10). The live board is the team's alone; a client
 * or a guest reads what was published of it, and nothing tells them there is more.
 */
import { createHash } from "node:crypto";
import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, outsideCommentCondition, toPerm, type PolicyContext } from "@repo/authz";
import {
  and,
  asc,
  canvasEdges,
  canvases,
  canvasPublications,
  canvasShapes,
  comments,
  eq,
  isNull,
  keyset,
  users,
  workspaceMembers,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import {
  addCanvasEdgeSchema,
  addCanvasItemsSchema,
  addCanvasShapesSchema,
  listCanvasShapesQuerySchema,
  pickCanvasShapesSchema,
  updateCanvasShapesSchema,
  canvasRowVersionQuerySchema,
  createCanvasCommentSchema,
  createCanvasPublicationCommentSchema,
  pageQuerySchema,
  publishCanvasSchema,
  removeCanvasItemsSchema,
  updateCanvasEdgeSchema,
  updateCanvasItemsSchema,
  type CanvasChangeMessage,
  type CanvasEdgeWire,
  type CanvasExternalItem,
  type CanvasItemWire,
} from "@repo/shared";
import type { StorageClient } from "@repo/storage";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { assertCanvasAllowed, boardCards, canvasCommands, canvasGone, cardChanged, publicationGone, publishable, type CanvasCaller, type CanvasEdgeRow, type CanvasItemRow } from "../commands/canvas.js";
import { annotationWire } from "../lib/canvas-annotations.js";
import { canvasShapeCommands, toShapeWire, type ShapeResult } from "../commands/canvas-shapes.js";
import { createComment } from "../commands/comments.js";
import { countedAmong, currentPublication, readPublication, shownOfPublication } from "../lib/canvas-external.js";
import type { DomainConfig } from "../lib/domain.js";
import { idempotently } from "../lib/idempotency.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { AuthzDeniedError, requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";

export interface CanvasRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient;
  /** Tells those watching a board what changed on it, once the change has committed. */
  publishChange?: (message: CanvasChangeMessage) => unknown;
}

const projectParams = z.object({ projectId: z.string().min(1) });
const edgeParams = projectParams.extend({ edgeId: z.string().min(1) });
const publicationParams = z.object({ publicationId: z.string().min(1) });
const withdrawParams = projectParams.extend({ publicationId: z.string().min(1) });

export function toItemWire(row: CanvasItemRow): CanvasItemWire {
  const { id, kind, x, y, width, height, stackKey, tone, rowVersion, noteText, title } = row;
  const target = row.deliverableId ?? row.projectFileId ?? row.storyboardFrameId ?? row.scriptId ?? row.taskId ?? row.commentId;
  const ref = target === null ? null : { id: target, ...(row.versionId ? { versionId: row.versionId } : {}), ...(row.scriptBlockId ? { blockId: row.scriptBlockId } : {}) };
  return { id, kind, x, y, width, height, stackKey, ref, ...(noteText === null ? {} : { noteText }), ...(title === null ? {} : { title }), tone, rowVersion };
}
const toEdgeWire = ({ id, fromItemId, toItemId, label, style, tone, rowVersion }: CanvasEdgeRow): CanvasEdgeWire => ({ id, from: fromItemId, to: toItemId, label, style, ...(tone === "neutral" ? {} : { tone }), rowVersion });

const pathOf = (url: string | null) => url && new URL(url).pathname;

/**
 * Names a card of a publication by what a client is shown of it, so it tells them nothing more.
 * Their count of the cards moves when one is hidden; this does not. The name of a video and the
 * signature of a picture's address can change while it stays the same card.
 */
function cardToken(publicationId: string, { kind, x, y, width, height, view }: Omit<CanvasExternalItem, "ordinal">): string {
  const shown =
    "deliverableId" in view
      ? [view.deliverableId, view.versionId]
      : "shotNumber" in view
        ? [view.versionId, view.shotNumber, view.caption, pathOf(view.imageUrl)]
        : [view.versionId, view.type, view.text];
  return createHash("sha256").update(JSON.stringify([publicationId, kind, x, y, width, height, ...shown])).digest("hex");
}

/** A note on a canvas as it is read: a card is named by the board's id for the team, by its number outside. */
function toCanvasCommentWire(row: typeof comments.$inferSelect, author: { name: string | null; role: string | null }, outside: boolean) {
  const { id, parentId, plainText, canvasOrdinal, canvasItemId, pinX, pinY, pinSpace, createdAt, resolvedAt, audience, guestIdentityId, guestName } = row;
  return {
    id,
    parentId,
    plainText,
    ordinal: canvasOrdinal,
    pin: pinSpace === null ? null : { x: pinX!, y: pinY!, space: pinSpace },
    author: { kind: guestIdentityId !== null ? "guest" : author.role === "client_reviewer" ? "client" : "member", name: author.name ?? guestName },
    createdAt,
    resolvedAt,
    ...(outside ? {} : { itemId: canvasItemId, visibility: audience }),
  };
}

/** One page of the notes under `where`, oldest first, as this reader sees each. */
export async function canvasNotes(
  authz: RequestAuthz,
  where: ReturnType<typeof eq>,
  filters: Record<string, string>,
  page: { cursor?: string; limit?: number },
  counted?: ReturnType<typeof countedAmong>,
) {
  const { repo } = authz;
  const outside = authz.actor.kind !== "member";
  const keys = keyset({ list: "canvas-comments", filters, sortBy: comments.createdAt, id: comments.id, direction: "asc", ...page } as Parameters<typeof keyset>[0]);
  const rows = await repo
    .select({ comment: comments, name: users.name, role: workspaceMembers.role, cursorKey: keys.key })
    .from(comments)
    .leftJoin(users, eq(users.id, comments.authorUserId))
    .leftJoin(workspaceMembers, eq(workspaceMembers.userId, comments.authorUserId))
    .where(and(where, isNull(comments.deletedAt), outside ? eq(comments.audience, "client") : undefined, keys.after))
    .orderBy(...keys.orderBy)
    .limit(keys.fetch);
  const { items, nextCursor } = keys.page(rows, (row) => row.comment.id);
  const policy = await authz.load({ commentIds: items.map((row) => row.comment.id) });
  return {
    comments: items
      .filter(({ comment }) => authorize(policy, { kind: "comment", id: comment.id }, "view").allow)
      .map(({ comment, name, role }) => toCanvasCommentWire(comment, { name, role }, outside))
      .map((note) => (counted ? counted(note) : note)),
    nextCursor,
  };
}

/** One note on a publication as a client reads it, counted like the rest of what they are shown. */
export async function outsideCanvasNote(authz: RequestAuthz, publicationId: string, commentId: string) {
  const projectId = (await authz.load({ canvasPublicationIds: [publicationId] })).canvasPublications.get(publicationId)!.projectId;
  const counted = countedAmong(await shownOfPublication(authz.repo, projectId, publicationId));
  return (await canvasNotes(authz, eq(comments.id, commentId), { commentId }, {}, counted)).comments[0] ?? null;
}

export function createCanvasRoutes(deps: CanvasRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const callerOf = (request: FastifyRequest, authz: RequestAuthz): CanvasCaller => ({
      actor: authz.actor,
      audit: { actorUserId: actorUserId(authz.actor)!, ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
    });

    /** The change is made whatever comes of this; a watcher who misses it reads the board again. */
    const announce = (
      request: FastifyRequest,
      repo: ScopedRepository,
      projectId: string,
      canvasId: string,
      itemIds: string[] = [],
      removedIds: string[] = [],
      shapeIds: string[] = [],
      removedShapeIds: string[] = [],
    ) => {
      void Promise.resolve()
        .then(() => deps.publishChange?.({ workspaceId: repo.workspaceId, projectId, canvasId, itemIds, removedIds, shapeIds, removedShapeIds }))
        .catch((err: unknown) => request.log.warn({ err }, "Could not tell a board's watchers of a change"));
    };

    /** A client is told the board is the team's (403) before anything is looked up. */
    async function forCanvas(request: FastifyRequest, projectId: string, action: Parameters<typeof assertCanvasAllowed>[2]) {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const policy = await authz.load({ canvasIds: [projectId] });
      authz.assert(policy, { kind: "workspace", id: repo.workspaceId }, "view_studio");
      assertCanvasAllowed(policy, projectId, action);
      return { authz, repo, policy, caller: callerOf(request, authz) };
    }
    const canvasRow = async (repo: ScopedRepository, projectId: string) => (await repo.select().from(canvases).where(eq(canvases.projectId, projectId)).limit(1))[0] ?? null;

    app.get("/api/v1/workspace/projects/:projectId/canvas", { schema: { params: projectParams } }, async (request) => {
      const { projectId } = request.params;
      const { authz, repo, policy } = await forCanvas(request, projectId, "view");
      const canvas = await canvasRow(repo, projectId);
      const publication = canvas && (await currentPublication(repo, projectId));
      // All of them: a board holds at most 2,000 cards and 4,000 arrows.
      const items = canvas ? await boardCards(repo, canvas.id) : [];
      const edges = canvas ? await repo.select().from(canvasEdges).where(eq(canvasEdges.canvasId, canvas.id)).orderBy(asc(canvasEdges.createdAt), asc(canvasEdges.id)) : [];
      return {
        canvas: canvas && { id: canvas.id, rowVersion: canvas.rowVersion, publication: publication && { id: publication.id, number: publication.number, publishedAt: publication.publishedAt } },
        items: items.map(toItemWire),
        edges: edges.map(toEdgeWire),
        _perm: toPerm(authz.allowedActions(policy, { kind: "canvas", id: projectId })),
      };
    });

    app.post("/api/v1/workspace/projects/:projectId/canvas/items", { schema: { params: projectParams, body: addCanvasItemsSchema } }, async (request, reply) => {
      const { projectId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "update");
      return idempotently(repo, request, reply, caller.audit.actorUserId, (complete) =>
        canvasCommands
          .addItems(repo, caller, projectId, request.body.items, (tx, rows) => complete(tx, { items: rows.map(toItemWire) }))
          .then((rows) => {
            announce(request, repo, projectId, rows[0]!.canvasId, rows.map((row) => row.id));
            return { items: rows.map(toItemWire) };
          }),
      );
    });

    app.patch("/api/v1/workspace/projects/:projectId/canvas/items", { schema: { params: projectParams, body: updateCanvasItemsSchema } }, async (request) => {
      const { projectId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "update");
      const results = await canvasCommands.updateItems(repo, caller, projectId, request.body);
      const moved = results.flatMap((result) => (result.status === "ok" ? [result.item] : []));
      if (moved.length > 0) announce(request, repo, projectId, moved[0]!.canvasId, moved.map((item) => item.id));
      return { items: results.map((result) => (result.status === "gone" ? result : { ...result, item: toItemWire(result.item) })) };
    });

    app.delete("/api/v1/workspace/projects/:projectId/canvas/items", { schema: { params: projectParams, body: removeCanvasItemsSchema } }, async (request) => {
      const { projectId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "update");
      const { canvasId, removed } = await canvasCommands.removeItems(repo, caller, projectId, request.body.ids);
      if (removed.length > 0) announce(request, repo, projectId, canvasId, [], removed);
      return { removed };
    });

    const written = (results: readonly ShapeResult[]) => results.flatMap((result) => (result.status === "ok" ? [result.shape.id] : []));
    const resultWire = (results: readonly ShapeResult[]) => ({ shapes: results.map((result) => (result.status === "gone" ? result : { ...result, shape: toShapeWire(result.shape) })) });

    // Drawings are apart from the board's answer, which does not change for them.
    app.get("/api/v1/workspace/projects/:projectId/canvas/shapes", { schema: { params: projectParams, querystring: listCanvasShapesQuerySchema } }, async (request) => {
      const { projectId } = request.params;
      const { repo } = await forCanvas(request, projectId, "view");
      const canvas = await canvasRow(repo, projectId);
      if (!canvas) return { shapes: [], nextCursor: null };
      const { cursor, limit } = request.query;
      const keys = keyset({ list: "canvas-shapes", filters: { canvasId: canvas.id }, sortBy: canvasShapes.createdAt, id: canvasShapes.id, direction: "asc", cursor, limit });
      const rows = await repo
        .select({ shape: canvasShapes, cursorKey: keys.key })
        .from(canvasShapes)
        .where(and(eq(canvasShapes.canvasId, canvas.id), isNull(canvasShapes.deletedAt), keys.after))
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.shape.id);
      return { shapes: items.map((row) => toShapeWire(row.shape)), nextCursor };
    });

    app.post("/api/v1/workspace/projects/:projectId/canvas/shapes", { schema: { params: projectParams, body: addCanvasShapesSchema } }, async (request, reply) => {
      const { projectId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "update");
      const { canvasId, shapes, added } = await canvasShapeCommands.add(repo, caller, projectId, request.body.shapes);
      if (added.length > 0) announce(request, repo, projectId, canvasId, [], [], added);
      return reply.status(201).send({ shapes: shapes.map(toShapeWire) });
    });

    app.patch("/api/v1/workspace/projects/:projectId/canvas/shapes", { schema: { params: projectParams, body: updateCanvasShapesSchema } }, async (request) => {
      const { projectId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "update");
      const { canvasId, results } = await canvasShapeCommands.update(repo, caller, projectId, request.body);
      if (written(results).length > 0) announce(request, repo, projectId, canvasId, [], [], written(results));
      return resultWire(results);
    });

    app.delete("/api/v1/workspace/projects/:projectId/canvas/shapes", { schema: { params: projectParams, body: pickCanvasShapesSchema } }, async (request) => {
      const { projectId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "update");
      const { canvasId, results } = await canvasShapeCommands.remove(repo, caller, projectId, request.body);
      if (written(results).length > 0) announce(request, repo, projectId, canvasId, [], [], [], written(results));
      return resultWire(results);
    });

    app.post("/api/v1/workspace/projects/:projectId/canvas/shapes/restore", { schema: { params: projectParams, body: pickCanvasShapesSchema } }, async (request) => {
      const { projectId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "update");
      const { canvasId, results } = await canvasShapeCommands.restore(repo, caller, projectId, request.body);
      if (written(results).length > 0) announce(request, repo, projectId, canvasId, [], [], written(results));
      return resultWire(results);
    });

    app.post("/api/v1/workspace/projects/:projectId/canvas/edges", { schema: { params: projectParams, body: addCanvasEdgeSchema } }, async (request, reply) => {
      const { projectId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "update");
      const edge = await canvasCommands.addEdge(repo, caller, projectId, request.body);
      announce(request, repo, projectId, edge.canvasId);
      return reply.status(201).send({ edge: toEdgeWire(edge) });
    });

    app.patch("/api/v1/workspace/projects/:projectId/canvas/edges/:edgeId", { schema: { params: edgeParams, body: updateCanvasEdgeSchema } }, async (request) => {
      const { projectId, edgeId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "update");
      const edge = await canvasCommands.updateEdge(repo, caller, projectId, edgeId, request.body);
      announce(request, repo, projectId, edge.canvasId);
      return { edge: toEdgeWire(edge) };
    });

    app.delete("/api/v1/workspace/projects/:projectId/canvas/edges/:edgeId", { schema: { params: edgeParams, querystring: canvasRowVersionQuerySchema } }, async (request) => {
      const { projectId, edgeId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "update");
      announce(request, repo, projectId, await canvasCommands.removeEdge(repo, caller, projectId, edgeId, request.query.expectedRowVersion));
      return { ok: true };
    });

    app.get("/api/v1/workspace/projects/:projectId/canvas/publications/preview", { schema: { params: projectParams } }, async (request) => {
      const { projectId } = request.params;
      const { repo } = await forCanvas(request, projectId, "publish_version");
      const canvas = await canvasRow(repo, projectId);
      if (!canvas) return { items: [], edges: [], hidden: 0, annotations: [], annotationsLeftOut: 0 };
      const { items, edges, hidden, annotations } = await publishable(repo, projectId, canvas.id, await boardCards(repo, canvas.id));
      return {
        items: await Promise.all(items.map(async ({ shown, ...place }) => ({ ...place, kind: shown.kind, view: await shown.view(deps.storage) }))),
        edges: edges.map(({ fromOrdinal, toOrdinal, style }) => ({ from: fromOrdinal, to: toOrdinal, style })),
        hidden,
        // Every word that would go out with the layer, as the client would read it.
        annotations: annotationWire(annotations.rows, new Map(items.map(({ ordinal }) => [ordinal, ordinal]))),
        annotationsLeftOut: annotations.leftOut,
      };
    });

    app.post("/api/v1/workspace/projects/:projectId/canvas/publications", { schema: { params: projectParams, body: publishCanvasSchema } }, async (request, reply) => {
      const { projectId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "publish_version");
      const wire = ({ id, number, createdAt }: typeof canvasPublications.$inferSelect) => ({ publication: { id, number, publishedAt: createdAt } });
      return idempotently(repo, request, reply, caller.audit.actorUserId, (complete) =>
        canvasCommands.publish(repo, caller, projectId, { tellClient: request.body.tellClient === true, includeAnnotations: request.body.includeAnnotations }, (tx, row) => complete(tx, wire(row))).then(wire),
      );
    });

    app.post("/api/v1/workspace/projects/:projectId/canvas/publications/:publicationId/withdraw", { schema: { params: withdrawParams } }, async (request) => {
      const { projectId, publicationId } = request.params;
      const { repo, caller } = await forCanvas(request, projectId, "publish_version");
      await canvasCommands.withdraw(repo, caller, projectId, publicationId);
      return { ok: true };
    });

    app.get("/api/v1/workspace/projects/:projectId/canvas/comments", { schema: { params: projectParams, querystring: pageQuerySchema } }, async (request) => {
      const { projectId } = request.params;
      const { authz, repo } = await forCanvas(request, projectId, "view");
      const canvas = await canvasRow(repo, projectId);
      if (!canvas) return { comments: [], nextCursor: null };
      return canvasNotes(authz, and(eq(comments.canvasId, canvas.id), isNull(comments.canvasPublicationId))!, { canvasId: canvas.id }, request.query);
    });

    app.post("/api/v1/workspace/projects/:projectId/canvas/comments", { schema: { params: projectParams, body: createCanvasCommentSchema } }, async (request, reply) => {
      const { projectId } = request.params;
      const { authz, repo } = await forCanvas(request, projectId, "comment_internal");
      const canvas = await canvasRow(repo, projectId);
      if (!canvas) throw canvasGone();
      const { body, parentId, itemId = null, pin = null } = request.body;
      const userId = actorUserId(authz.actor)!;
      const { comment } = await createComment(repo, {
        subject: { kind: "canvas", id: canvas.id, itemId, pin },
        author: { kind: "staff", userId, mayChooseAudience: false },
        body,
        parentId,
      });
      return reply.status(201).send({ comment: toCanvasCommentWire(comment, { name: authz.signedIn!.user.name, role: null }, false) });
    });

    /** The team, or a client of the project for the publication shown now. */
    async function forPublication(request: FastifyRequest, publicationId: string, action: "view" | "comment") {
      const authz = await requireRequestAuthz(deps, request);
      const ref = { kind: "canvas_publication", id: publicationId } as const;
      const policy: PolicyContext = await authz.load({ canvasPublicationIds: [publicationId] });
      const view = authorize(policy, ref, "view");
      if (!view.allow) throw view.status === 404 ? publicationGone() : new AuthzDeniedError(view);
      authz.assert(policy, ref, action);
      return { authz, repo: authz.repo, policy, ref, projectId: policy.canvasPublications.get(publicationId)!.projectId };
    }

    app.get("/api/v1/workspace/canvas-publications/:publicationId/comments", { schema: { params: publicationParams, querystring: pageQuerySchema } }, async (request) => {
      const { publicationId } = request.params;
      const { authz, repo, policy, ref, projectId } = await forPublication(request, publicationId, "view");
      const counted = authz.actor.kind === "member" ? undefined : countedAmong(await shownOfPublication(repo, projectId, publicationId));
      const where = and(eq(comments.canvasPublicationId, publicationId), outsideCommentCondition(policy, ref))!;
      return canvasNotes(authz, where, { publicationId }, request.query, counted);
    });

    app.post("/api/v1/workspace/canvas-publications/:publicationId/comments", { schema: { params: publicationParams, body: createCanvasPublicationCommentSchema } }, async (request, reply) => {
      const { publicationId } = request.params;
      const { authz, repo, policy, ref, projectId } = await forPublication(request, publicationId, "comment");
      const { body, parentId, ordinal = null, cardToken: seen, pin = null, visibility } = request.body;
      const userId = actorUserId(authz.actor)!;
      const forClient = authz.actor.kind === "client";
      // A client names only a card they are shown, by their own count of those.
      const kept = forClient ? await shownOfPublication(repo, projectId, publicationId) : null;
      let stored = ordinal;
      if (kept && ordinal !== null) {
        const at = kept[ordinal];
        // The count moves when a card is hidden under an open page: the token has to agree with it.
        if (!at || seen !== cardToken(publicationId, { ...at.card, kind: at.shown.kind, view: await at.shown.view(deps.storage) })) throw cardChanged();
        stored = at.card.ordinal;
      }
      const canvas = await canvasRow(repo, projectId);
      const { comment } = await createComment(repo, {
        subject: { kind: "canvas_publication", id: publicationId, canvasId: canvas!.id, ordinal: stored, pin },
        author: forClient ? { kind: "client", userId } : { kind: "staff", userId, mayChooseAudience: authorize(policy, ref, "comment_client").allow },
        body,
        parentId,
        requestedAudience: visibility,
      });
      const wire = toCanvasCommentWire(comment, { name: authz.signedIn!.user.name, role: forClient ? "client_reviewer" : null }, forClient);
      return reply.status(201).send({ comment: kept ? countedAmong(kept)(wire) : wire });
    });

    // What the client is shown of the project's canvas. There is no canvas to them until something is published.
    app.get("/api/v1/workspace/portal/projects/:projectId/canvas", { schema: { params: projectParams } }, async (request) => {
      const { projectId } = request.params;
      const authz = await requireRequestAuthz(deps, request);
      await authz.authorize({ kind: "workspace", id: authz.repo.workspaceId }, "view");
      if (authz.actor.kind !== "client") throw publicationGone();
      const publication = await currentPublication(authz.repo, projectId);
      if (!publication) throw publicationGone();
      const ref = { kind: "canvas_publication", id: publication.id } as const;
      const policy = await authz.load({ canvasPublicationIds: [publication.id] });
      if (!authorize(policy, ref, "view").allow) throw publicationGone();
      const { wire } = await readPublication(authz.repo, projectId, publication, deps.storage);
      const items = wire.items.map((item) => ({ ...item, cardToken: cardToken(publication.id, item) }));
      return { id: publication.id, ...wire, items, _perm: toPerm(authz.allowedActions(policy, ref)) };
    });
  };
}
