/**
 * Tree B: the raw footage and assets of a project (FOLDERS-V2-AND-HIERARCHY-PLAN
 * §7–§11). Staff only. Rows come through `visibleRawCondition`, so a hidden folder
 * is neither named nor counted, and answers as an unknown id does. No response
 * has an email, and someone with only a task here is named no other owner.
 */
import type { AppAuth } from "@repo/auth";
import {
  actorUserId,
  authorize,
  hasPlaceInTree,
  toPerm,
  visibleRawCondition,
  type PolicyContext,
  type ResourceAction,
} from "@repo/authz";
import {
  and,
  eq,
  ilike,
  inArray,
  isNull,
  keyset,
  projectFileMedia,
  projectFileName,
  projectFiles,
  rawFolders,
  type Database,
  type RawOwnerFilter,
  type ScopedRepository,
} from "@repo/db";
import {
  assignRawSchema,
  createRawFolderSchema,
  deleteRawQuerySchema,
  fileExtension,
  moveRawFilesSchema,
  moveRawFolderSchema,
  RAW_FOLDERS_SHOWN,
  RAW_LINK_TTL_SECONDS,
  rawAssigneesQuerySchema,
  rawLinksSchema,
  rawListQuerySchema,
  rawManifestQuerySchema,
  renameRawFileSchema,
  renameRawFolderSchema,
  sanitizeFileName,
  type RawFileItem,
  type RawFolderItem,
  type RawLink,
  type RawLinks,
  type RawManifest,
  type RawOwner,
} from "@repo/shared";
import { getQuantizedPresignTtl, isWorkspaceObjectKey, type InlineAs, type PresignWindow, type StorageClient } from "@repo/storage";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { raw as commands } from "../commands/raw.js";
import type { AuditSource } from "../commands/support.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { containing } from "../lib/search.js";
import { idempotently } from "../lib/idempotency.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { rateLimited } from "../plugins/auth-rate-limit.js";
import { AuthzDeniedError, requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";

export interface RawRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient | undefined;
}

const RAW_URL_TTL_SECONDS = 900;
/** Batches of links one person may ask for: at 200 files each, 6,000 files a minute. */
const LINK_BATCHES = { max: 30, timeWindow: 60_000 };
/** People offered at once; `q` finds the others. */
const ASSIGNEES_SHOWN = 50;
/** What a player shows. Anything else is only ever downloaded: a page or an SVG could run a script. */
const PLAYABLE = /^(video|audio)\/|^image\/(?!svg)/i;
/** What an upload is stored as unless it is a video (`canonicalContentType`). */
const UNTYPED = "application/octet-stream";
/** What a browser draws or plays and never runs, by extension: the only names that stand in for a stored type. */
const PLAYABLE_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["m4a", "audio/mp4"],
  ["ogg", "audio/ogg"],
]);
const projectParams = z.object({ projectId: z.string().min(1) });
const folderParams = projectParams.extend({ folderId: z.string().min(1) });
const fileParams = projectParams.extend({ fileId: z.string().min(1) });

/** A pattern that finds the text as it is written. */

/** An unknown id, a hidden item and one of another project get this one answer. */
const notFound = () => new AuthzDeniedError({ allow: false, status: 404, reason: "not_found" });
const unavailable = () => new ApiHttpError(404, "MEDIA_UNAVAILABLE", "Media is not available.");

const auditOf = (authz: RequestAuthz, request: FastifyRequest): AuditSource => ({
  actorUserId: actorUserId(authz.actor),
  ipAddress: getClientIp(request),
  userAgent: getUserAgent(request),
});

/** Allows `action` on a folder of this project, or throws. */
function assertFolder(
  authz: RequestAuthz,
  policy: PolicyContext,
  projectId: string,
  folderId: string,
  action: ResourceAction<"raw_folder">,
): void {
  authz.assert(policy, { kind: "raw_folder", id: folderId }, action);
  if (policy.rawFolders.get(folderId)!.projectId !== projectId) throw notFound();
}

/** Allows `action` on a file of this project, or throws. */
function assertFile(
  authz: RequestAuthz,
  policy: PolicyContext,
  projectId: string,
  fileId: string,
  action: ResourceAction<"project_file">,
): void {
  authz.assert(policy, { kind: "project_file", id: fileId }, action);
  if (policy.projectFiles.get(fileId)!.projectId !== projectId) throw notFound();
}

/**
 * Allows whoever has a place in the studio and in this project to ask for its raw
 * files. Everyone else gets the one answer of an unknown project: also a client who
 * may see the project itself, and whoever is not on it (`not_member` would tell them
 * that there is one).
 */
function assertRawOf(authz: RequestAuthz, policy: PolicyContext, projectId: string): void {
  const project = authorize(policy, { kind: "project", id: projectId }, "view");
  if (!project.allow && project.status !== 404) throw new AuthzDeniedError(project);
  if (!project.allow || !authorize(policy, { kind: "workspace", id: authz.repo.workspaceId }, "view_studio").allow) throw notFound();
}

type Owners = Pick<RawFolderItem, "owners" | "othersCount" | "ownersFrom">;

/** Who each item belongs to, as this caller may know it (§9 "Audience rules"). */
export async function ownersOf(
  repo: ScopedRepository,
  policy: PolicyContext,
  projectId: string,
  items: { folderIds: readonly string[]; fileIds: readonly string[] },
): Promise<(kind: "folder" | "file", id: string) => Owners> {
  const { actor } = policy;
  const limited = !hasPlaceInTree(policy, projectId);
  const rows = await repo.raw.owners({
    ...items,
    visible: visibleRawCondition(policy, projectId),
    onlyUserId: limited && actor.kind === "member" ? actor.userId : undefined,
  });
  const byItem = new Map<string, { owners: RawOwner[]; othersCount: number; ownersFrom: Owners["ownersFrom"] }>();
  for (const { kind, id, person, from } of rows) {
    const key = `${kind}:${id}`;
    const entry = byItem.get(key) ?? { owners: [], othersCount: 0, ownersFrom: from };
    if (person) entry.owners.push(person);
    else entry.othersCount += 1;
    byItem.set(key, entry);
  }
  return (kind, id) => byItem.get(`${kind}:${id}`) ?? { owners: [], othersCount: 0, ownersFrom: null };
}

export function createRawRoutes(deps: RawRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    /** On top of the limit per address, which people in one office share. */
    const countLinkBatch = app.createRateLimit({
      ...LINK_BATCHES,
      keyGenerator: async (request) => `raw-links:${actorUserId((await requireRequestAuthz(deps, request)).actor)}`,
    });

    app.get(
      "/api/v1/workspace/projects/:projectId/raw",
      { schema: { params: projectParams, querystring: rawListQuerySchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        const { projectId } = request.params;
        const { folderId = null, owner: askedOwner, kind, sort, search, cursor, limit } = request.query;
        const policy = await authz.load({ projectIds: [projectId], rawFolderIds: folderId === null ? [] : [folderId] });
        authz.assert(policy, { kind: "workspace", id: repo.workspaceId }, "view_studio");
        authz.assert(policy, { kind: "project", id: projectId }, "view");
        // Otherwise the filter would tell someone with only a task who is here and what they own.
        if (askedOwner !== undefined && askedOwner !== "me" && !hasPlaceInTree(policy, projectId)) {
          throw new AuthzDeniedError({ allow: false, status: 403, reason: "role" });
        }
        if (folderId !== null) assertFolder(authz, policy, projectId, folderId, "view");

        const owner: RawOwnerFilter | undefined =
          askedOwner === "me" && actor.kind === "member"
            ? { userId: actor.userId }
            : askedOwner === undefined || askedOwner === "none"
              ? askedOwner
              : { memberId: askedOwner };
        const visible = visibleRawCondition(policy, projectId);
        const namePattern = search === undefined ? undefined : containing(search);
        const place = { projectId, folderId, visible, owner, namePattern };

        const path = folderId === null ? [] : await repo.raw.path(folderId, visible);
        const folders = cursor === undefined ? await repo.raw.folders(place, RAW_FOLDERS_SHOWN) : [];
        const keys = keyset({
          list: "raw-files",
          filters: { projectId, folderId: folderId ?? undefined, owner: askedOwner, kind, search },
          sortBy: sort === "name_asc" ? projectFileName : projectFiles.createdAt,
          id: projectFiles.id,
          direction: sort === "name_asc" ? "asc" : "desc",
          limit,
          cursor,
        });
        const rows = await repo
          .select({
            id: projectFiles.id,
            name: projectFiles.name,
            kind: projectFiles.kind,
            mimeType: projectFiles.mimeType,
            sizeBytes: projectFiles.sizeBytes,
            createdAt: projectFiles.createdAt,
            taskId: projectFiles.taskId,
            rowVersion: projectFiles.rowVersion,
            mediaStatus: projectFileMedia.status,
            posterKey: projectFileMedia.posterKey,
            durationMs: projectFileMedia.durationMs,
            cursorKey: keys.key,
          })
          .from(projectFiles)
          .leftJoin(projectFileMedia, eq(projectFileMedia.projectFileId, projectFiles.id))
          .where(
            and(
              eq(projectFiles.projectId, projectId),
              isNull(projectFiles.deletedAt),
              repo.raw.files(place),
              kind && eq(projectFiles.kind, kind),
              namePattern === undefined ? undefined : ilike(projectFiles.name, namePattern),
              keys.after,
            ),
          )
          .orderBy(...keys.orderBy)
          .limit(keys.fetch);
        const { items: files, nextCursor } = keys.page(rows, (row) => row.id);

        const folderIds = folders.map((row) => row.id);
        const fileIds = files.map((row) => row.id);
        const perms = await authz.load({ rawFolderIds: folderIds, projectFileIds: fileIds });
        const owners = await ownersOf(repo, policy, projectId, { folderIds, fileIds });
        const posterUrl = async (key: string | null) =>
          deps.storage && isWorkspaceObjectKey(key, repo.workspaceId) ? deps.storage.presignGetObject(key, getQuantizedPresignTtl()) : null;

        return {
          path,
          folders: folders
            .filter(({ id }) => authorize(perms, { kind: "raw_folder", id }, "view").allow)
            .map(
              ({ id, name, rowVersion, ...counts }): RawFolderItem => ({
                id,
                name,
                counts,
                ...owners("folder", id),
                rowVersion,
                _perm: toPerm(authz.allowedActions(perms, { kind: "raw_folder", id }), rowVersion),
              }),
            ),
          files: await Promise.all(
            files
              .filter(({ id }) => authorize(perms, { kind: "project_file", id }, "view").allow)
              .map(
                async ({ id, taskId, mediaStatus, posterKey, durationMs, rowVersion, ...file }): Promise<RawFileItem> => ({
                  id,
                  ...file,
                  isTaskFile: taskId !== null,
                  media: { status: mediaStatus ?? "none", posterUrl: await posterUrl(posterKey), durationMs },
                  ...owners("file", id),
                  rowVersion,
                  _perm: toPerm(authz.allowedActions(perms, { kind: "project_file", id }), rowVersion),
                }),
              ),
          ),
          nextCursor,
        };
      },
    );

    // Every file below a folder, to be written to a disk. In the order they were uploaded:
    // unlike a name or a path, that does not change while someone reads the pages.
    app.get(
      "/api/v1/workspace/projects/:projectId/raw/manifest",
      { schema: { params: projectParams, querystring: rawManifestQuerySchema } },
      async (request): Promise<RawManifest> => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const { projectId } = request.params;
        const { folderId = null, cursor, limit } = request.query;
        const policy = await authz.load({ projectIds: [projectId], rawFolderIds: folderId === null ? [] : [folderId] });
        assertRawOf(authz, policy, projectId);
        if (folderId !== null) assertFolder(authz, policy, projectId, folderId, "view");

        const visible = visibleRawCondition(policy, projectId);
        const keys = keyset({
          list: "raw-manifest",
          filters: { projectId, folderId: folderId ?? undefined },
          sortBy: projectFiles.createdAt,
          id: projectFiles.id,
          direction: "asc",
          limit,
          cursor,
        });
        const rows = await repo
          .select({
            id: projectFiles.id,
            name: projectFiles.name,
            sizeBytes: projectFiles.sizeBytes,
            folderId: projectFiles.rawFolderId,
            cursorKey: keys.key,
          })
          .from(projectFiles)
          .where(
            and(
              eq(projectFiles.projectId, projectId),
              isNull(projectFiles.deletedAt),
              // Any name, which is asked of every depth below the place.
              repo.raw.files({ projectId, folderId, visible, namePattern: "%" }),
              keys.after,
            ),
          )
          .orderBy(...keys.orderBy)
          .limit(keys.fetch);
        const { items, nextCursor } = keys.page(rows, (row) => row.id);

        // Only the folders the caller sees (at most 2,000): a path cannot name one above them.
        const seen = await repo
          .select({ id: rawFolders.id, parentId: rawFolders.parentId, name: rawFolders.name })
          .from(rawFolders)
          .where(and(eq(rawFolders.projectId, projectId), isNull(rawFolders.deletedAt), visible?.folders));
        const folders = new Map(seen.map((row) => [row.id, row]));
        /** Null: moved out of the folder asked for since the page was read. */
        const pathOf = (file: (typeof items)[number]): string | null => {
          const parts = [sanitizeFileName(file.name)];
          let at = file.folderId;
          while (at !== folderId) {
            const folder = at === null ? undefined : folders.get(at);
            if (!folder) return folderId === null ? parts.join("/") : null;
            parts.unshift(sanitizeFileName(folder.name));
            at = folder.parentId;
          }
          return parts.join("/");
        };

        const perms = await authz.load({ projectFileIds: items.map((file) => file.id) });
        const files = items.flatMap((file) => {
          const path = pathOf(file);
          if (path === null || !authorize(perms, { kind: "project_file", id: file.id }, "download").allow) return [];
          return [{ id: file.id, path, sizeBytes: file.sizeBytes }];
        });
        return { files, nextCursor };
      },
    );

    app.post(
      "/api/v1/workspace/projects/:projectId/raw/folders",
      { schema: { params: projectParams, body: createRawFolderSchema } },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId } = request.params;
        const { parentId = null, name } = request.body;
        if (parentId === null) await authz.authorize({ kind: "project", id: projectId }, "create_folder");
        else assertFolder(authz, await authz.load({ rawFolderIds: [parentId] }), projectId, parentId, "create_folder");
        const input = { projectId, parentId, name, audit: auditOf(authz, request) };
        return idempotently(authz.repo, request, reply, actorUserId(authz.actor)!, (complete) =>
          commands.createFolder(authz.repo, input, complete),
        );
      },
    );

    app.patch(
      "/api/v1/workspace/projects/:projectId/raw/folders/:folderId",
      { schema: { params: folderParams, body: renameRawFolderSchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId, folderId } = request.params;
        assertFolder(authz, await authz.load({ rawFolderIds: [folderId] }), projectId, folderId, "update");
        return commands.renameFolder(authz.repo, { ...request.params, ...request.body, audit: auditOf(authz, request) });
      },
    );

    app.post(
      "/api/v1/workspace/projects/:projectId/raw/folders/:folderId/move",
      { schema: { params: folderParams, body: moveRawFolderSchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId, folderId } = request.params;
        const { parentId } = request.body;
        const policy = await authz.load({ rawFolderIds: parentId === null ? [folderId] : [folderId, parentId] });
        assertFolder(authz, policy, projectId, folderId, "update");
        if (parentId !== null) assertFolder(authz, policy, projectId, parentId, "view");
        return commands.moveFolder(authz.repo, { ...request.params, ...request.body, audit: auditOf(authz, request) });
      },
    );

    app.delete(
      "/api/v1/workspace/projects/:projectId/raw/folders/:folderId",
      { schema: { params: folderParams, querystring: deleteRawQuerySchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId, folderId } = request.params;
        assertFolder(authz, await authz.load({ rawFolderIds: [folderId] }), projectId, folderId, "delete");
        return commands.removeFolder(authz.repo, { ...request.params, ...request.query, audit: auditOf(authz, request) });
      },
    );

    app.patch(
      "/api/v1/workspace/projects/:projectId/raw/files/:fileId",
      { schema: { params: fileParams, body: renameRawFileSchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId, fileId } = request.params;
        assertFile(authz, await authz.load({ projectFileIds: [fileId] }), projectId, fileId, "update");
        return commands.renameFile(authz.repo, { ...request.params, ...request.body, audit: auditOf(authz, request) });
      },
    );

    app.delete(
      "/api/v1/workspace/projects/:projectId/raw/files/:fileId",
      { schema: { params: fileParams, querystring: deleteRawQuerySchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId, fileId } = request.params;
        assertFile(authz, await authz.load({ projectFileIds: [fileId] }), projectId, fileId, "delete");
        return commands.removeFile(authz.repo, { ...request.params, ...request.query, audit: auditOf(authz, request) });
      },
    );

    app.post(
      "/api/v1/workspace/projects/:projectId/raw/files/move",
      { schema: { params: projectParams, body: moveRawFilesSchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId } = request.params;
        const { files, folderId } = request.body;
        const policy = await authz.load({
          projectFileIds: files.map((file) => file.id),
          rawFolderIds: folderId === null ? [] : [folderId],
        });
        for (const { id } of files) assertFile(authz, policy, projectId, id, "update");
        if (folderId !== null) assertFolder(authz, policy, projectId, folderId, "view");
        return commands.moveFiles(authz.repo, { projectId, files, folderId, audit: auditOf(authz, request) });
      },
    );

    /** The keys of a file the caller may `action`, and where to sign them. */
    async function mediaOf(request: FastifyRequest, params: z.infer<typeof fileParams>, action: "view" | "download") {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const { projectId, fileId } = params;
      assertFile(authz, await authz.load({ projectFileIds: [fileId] }), projectId, fileId, action);
      const { storage } = deps;
      if (!storage) throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Object storage client is not configured.");
      const [file] = await repo
        .select({
          id: projectFiles.id,
          name: projectFiles.name,
          mimeType: projectFiles.mimeType,
          objectKey: projectFiles.objectKey,
          status: projectFileMedia.status,
          proxyKey: projectFileMedia.proxyKey,
        })
        .from(projectFiles)
        .leftJoin(projectFileMedia, eq(projectFileMedia.projectFileId, projectFiles.id))
        .where(and(eq(projectFiles.id, fileId), isNull(projectFiles.deletedAt)))
        .limit(1);
      if (!file) throw notFound();
      /** A stored key is data: never sign one that leaves this workspace. */
      const sign = async (key: string, as?: string | InlineAs, life: number | PresignWindow = RAW_URL_TTL_SECONDS) => {
        if (!isWorkspaceObjectKey(key, repo.workspaceId)) throw unavailable();
        return { url: await storage.presignGetObject(key, life, as), expiresInSeconds: RAW_URL_TTL_SECONDS };
      };
      return { file, sign };
    }

    app.get(
      "/api/v1/workspace/projects/:projectId/raw/files/:fileId/download",
      { schema: { params: fileParams } },
      async (request) => {
        const { file, sign } = await mediaOf(request, request.params, "download");
        return { id: file.id, fileName: file.name, ...(await sign(file.objectKey, file.name)) };
      },
    );

    app.get(
      "/api/v1/workspace/projects/:projectId/raw/files/:fileId/playback",
      { schema: { params: fileParams } },
      async (request) => {
        const { file, sign } = await mediaOf(request, request.params, "view");
        if (file.status === "ready" && file.proxyKey !== null) {
          return { id: file.id, source: "preview", mimeType: "video/mp4", ...(await sign(file.proxyKey, undefined, getQuantizedPresignTtl())) };
        }
        if (file.mimeType === UNTYPED) {
          const mimeType = PLAYABLE_EXTENSIONS.get(fileExtension(file.name));
          if (mimeType === undefined) throw unavailable();
          return { id: file.id, source: "original", mimeType, ...(await sign(file.objectKey, { inlineAs: mimeType })) };
        }
        if (!PLAYABLE.test(file.mimeType)) throw unavailable();
        return { id: file.id, source: "original", mimeType: file.mimeType, ...(await sign(file.objectKey)) };
      },
    );

    // Links to many originals at once. Whoever holds one has the file, so they are short,
    // go into the answer alone, and are never logged or stored: no idempotency key either,
    // for that would keep the answer.
    app.post(
      "/api/v1/workspace/projects/:projectId/raw/files/download-links",
      { schema: { params: projectParams, body: rawLinksSchema } },
      async (request): Promise<RawLinks> => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const { projectId } = request.params;
        const { fileIds } = request.body;
        const policy = await authz.load({ projectIds: [projectId], projectFileIds: fileIds });
        assertRawOf(authz, policy, projectId);
        const batch = await countLinkBatch(request);
        if (!batch.isAllowed && batch.isExceeded) throw rateLimited(batch.ttl / 1000);
        const { storage } = deps;
        if (!storage) throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Object storage client is not configured.");

        const allowed = fileIds.filter(
          (id) =>
            authorize(policy, { kind: "project_file", id }, "download").allow && policy.projectFiles.get(id)?.projectId === projectId,
        );
        const rows = await repo
          .select({ id: projectFiles.id, name: projectFiles.name, objectKey: projectFiles.objectKey })
          .from(projectFiles)
          .where(and(eq(projectFiles.projectId, projectId), inArray(projectFiles.id, allowed), isNull(projectFiles.deletedAt)));
        const byId = new Map(rows.map((row) => [row.id, row]));
        const files = await Promise.all(
          fileIds.map(async (id): Promise<RawLink> => {
            const file = byId.get(id);
            if (!file) return { id, denied: "not_found" };
            // A stored key is data: never sign one that leaves this workspace.
            if (!isWorkspaceObjectKey(file.objectKey, repo.workspaceId)) return { id, denied: "unavailable" };
            // Never empty, for without a name the link would open the file in place.
            const fileName = sanitizeFileName(file.name);
            return { id, fileName, url: await storage.presignGetObject(file.objectKey, RAW_LINK_TTL_SECONDS, fileName) };
          }),
        );
        // Before the answer: without its row, no one gets a link.
        const count = files.filter((file) => "url" in file).length;
        await commands.auditLinks(repo, { projectId, count, audit: auditOf(authz, request) });
        return { files, expiresInSeconds: RAW_LINK_TTL_SECONDS };
      },
    );

    app.put(
      "/api/v1/workspace/projects/:projectId/raw/assignments",
      { schema: { params: projectParams, body: assignRawSchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId } = request.params;
        const { targets, add, remove } = request.body;
        const idsOf = (kind: "folder" | "file") => targets.filter((target) => target.kind === kind).map((target) => target.id);
        const [folderIds, fileIds] = [idsOf("folder"), idsOf("file")];
        const policy = await authz.load({ rawFolderIds: folderIds, projectFileIds: fileIds });
        for (const id of folderIds) assertFolder(authz, policy, projectId, id, "assign_raw");
        for (const id of fileIds) assertFile(authz, policy, projectId, id, "assign_raw");
        await commands.assign(authz.repo, { projectId, targets, add, remove, audit: auditOf(authz, request) });
        const owners = await ownersOf(authz.repo, policy, projectId, { folderIds, fileIds });
        return { targets: targets.map(({ kind, id }) => ({ kind, id, ...owners(kind, id) })) };
      },
    );

    app.get(
      "/api/v1/workspace/projects/:projectId/raw/assignees",
      { schema: { params: projectParams, querystring: rawAssigneesQuerySchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId } = request.params;
        const { q } = request.query;
        const policy = await authz.load({ projectIds: [projectId] });
        // First, so that a client is told the same of every project, granted, unknown or neither.
        authz.assert(policy, { kind: "workspace", id: authz.repo.workspaceId }, "view_studio");
        authz.assert(policy, { kind: "project", id: projectId }, "assign_raw");
        const namePattern = q === undefined ? undefined : containing(q);
        const assignees: RawOwner[] = await authz.repo.raw.people({ projectId, namePattern, limit: ASSIGNEES_SHOWN });
        return { assignees };
      },
    );
  };
}
