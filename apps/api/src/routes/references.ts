/**
 * The one resolver (CANVAS-MODE-PLAN §6). A block stores ids; here they become what the caller
 * may see now. For the team only: a client or guest cannot name ids, they open what was published.
 */
import { authorize, type ResourceRef } from "@repo/authz";
import {
  and,
  comments,
  storyboardFrames,
  storyboardImages,
  storyboards,
  deliverables,
  eq,
  inArray,
  isNull,
  not,
  or,
  projectFileMedia,
  projectFiles,
  scripts,
  scriptVersions,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceResources,
  type ScopedRepository,
} from "@repo/db";
import { liveScriptBlocks } from "@repo/domain/script-yjs";
import { eachScriptBlock, resolveReferencesSchema, scriptBlockText, type Reference, type ReferenceKind, type ReferenceViews, type ResolvedReference, type ScriptBlock } from "@repo/shared";
import { getQuantizedPresignTtl, isWorkspaceObjectKey, type StorageClient } from "@repo/storage";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { derivedKeyOrNull, ownObjectKeyOrNull } from "../lib/derived-keys.js";
import { durationMsOf } from "../lib/media-wire.js";
import { requireRequestAuthz, type AuthzDeps } from "../middleware/authz.js";

export interface ReferenceRoutesDeps extends AuthzDeps {
  storage?: StorageClient;
}

/** A view for one reference, or null when the row is not there (any more). Signs its poster only then. */
type Shown<Kind extends ReferenceKind> = (ref: Reference) => ReferenceViews[Kind] | null | Promise<ReferenceViews[Kind] | null>;
type Loader<Kind extends ReferenceKind> = (refs: readonly Reference[]) => Promise<Shown<Kind>>;

const idsOf = (refs: readonly Reference[]) => [...new Set(refs.map((ref) => ref.id))];
const versionIdsOf = (refs: readonly Reference[]) => [...new Set(refs.flatMap((ref) => ref.versionId ?? []))];
const byId = <Row extends { id: string }>(rows: readonly Row[]) => new Map(rows.map((row) => [row.id, row]));

/** The blocks of a stored document, or none where it cannot be read: one bad row is not the whole answer's. */
function readable(bytes: Uint8Array | null, base64: string | null) {
  try {
    return liveScriptBlocks([bytes, base64 === null ? null : Buffer.from(base64, "base64")]);
  } catch {
    return null;
  }
}

/** What `view` is asked of: the thing, and the version when one is named. That the two belong together is the loader's. */
const REFERS_TO: Record<Exclude<ReferenceKind, "library_item" | "storyboard_frame">, (ref: Reference) => ResourceRef[]> = {
  task: ({ id }) => [{ kind: "task", id }],
  comment: ({ id }) => [{ kind: "comment", id }],
  project_file: ({ id }) => [{ kind: "project_file", id }],
  deliverable: ({ id, versionId }) => [{ kind: "deliverable", id }, ...(versionId ? [{ kind: "version" as const, id: versionId }] : [])],
  script: ({ id, versionId }) => [{ kind: "script", id }, ...(versionId ? [{ kind: "script_version" as const, id: versionId }] : [])],
};

/** One query for each kind, whatever the number of references; each is given those the caller may view. */
function loaders(repo: ScopedRepository, storage: StorageClient | undefined): { [Kind in ReferenceKind]: Loader<Kind> } {
  const signed = async (key: string | null) => (key && storage ? storage.presignGetObject(key, getQuantizedPresignTtl()) : null);
  return {
    task: async (refs) => {
      const rows = byId(
        await repo
          .select({ id: tasks.id, projectId: tasks.projectId, title: tasks.title, label: workflowStatuses.label, color: workflowStatuses.color, assignee: users.name, dueAt: tasks.dueAt })
          .from(tasks)
          .innerJoin(workflowStatuses, eq(workflowStatuses.id, tasks.statusId))
          .leftJoin(users, eq(users.id, tasks.assigneeId))
          .where(inArray(tasks.id, idsOf(refs))),
      );
      return ({ id }) => {
        const row = rows.get(id);
        if (!row) return null;
        const { label, color, assignee, ...task } = row;
        return { ...task, status: { label, color }, assignee: assignee === null ? null : { name: assignee } };
      };
    },

    project_file: async (refs) => {
      const rows = byId(
        await repo
          .select({
            id: projectFiles.id, projectId: projectFiles.projectId, name: projectFiles.name, fileKind: projectFiles.kind,
            media: projectFileMedia.status, posterKey: projectFileMedia.posterKey, proxyKey: projectFileMedia.proxyKey, durationMs: projectFileMedia.durationMs,
          })
          .from(projectFiles)
          .leftJoin(projectFileMedia, eq(projectFileMedia.projectFileId, projectFiles.id))
          .where(and(inArray(projectFiles.id, idsOf(refs)), isNull(projectFiles.deletedAt))),
      );
      return async ({ id }) => {
        const row = rows.get(id);
        if (!row) return null;
        const { posterKey, proxyKey, media, ...file } = row;
        return {
          ...file,
          media: media ?? "none",
          posterUrl: await signed(isWorkspaceObjectKey(posterKey, repo.workspaceId) ? posterKey : null),
          playable: media === "ready" && proxyKey !== null,
        };
      };
    },

    storyboard_frame: async (refs) => {
      const rows = byId(
        await repo
          .select({ id: storyboardFrames.id, storyboardId: storyboardFrames.storyboardId, projectId: storyboards.projectId, shotNumber: storyboardFrames.shotNumber, caption: storyboardFrames.caption, imageKey: storyboardImages.thumbObjectKey })
          .from(storyboardFrames)
          .innerJoin(storyboards, eq(storyboards.id, storyboardFrames.storyboardId))
          .leftJoin(storyboardImages, eq(storyboardImages.id, storyboardFrames.imageId))
          .where(and(inArray(storyboardFrames.id, idsOf(refs)), isNull(storyboardFrames.deletedAt), isNull(storyboards.deletedAt))),
      );
      return async ({ id }) => {
        const row = rows.get(id);
        if (!row) return null;
        const { imageKey, ...frame } = row;
        return { ...frame, imageUrl: await signed(ownObjectKeyOrNull(imageKey, repo.workspaceId)) };
      };
    },

    comment: async (refs) => {
      const rows = byId(
        await repo
          .select({ id: comments.id, plainText: comments.plainText, userName: users.name, guestName: comments.guestName })
          .from(comments)
          .leftJoin(users, eq(users.id, comments.authorUserId))
          .where(and(inArray(comments.id, idsOf(refs)), isNull(comments.deletedAt))),
      );
      return ({ id }) => {
        const row = rows.get(id);
        return row ? { id, plainText: row.plainText ?? "", authorName: row.userName ?? row.guestName } : null;
      };
    },

    library_item: async (refs) => {
      const { id, title, category, kind: fileKind, fileName } = workspaceResources;
      const rows = byId(await repo.select({ id, title, category, fileKind, fileName }).from(workspaceResources).where(inArray(id, idsOf(refs))));
      return (ref) => rows.get(ref.id) ?? null;
    },

    deliverable: async (refs) => {
      const rows = await repo
        .select({
          id: deliverables.id, projectId: deliverables.projectId, name: deliverables.name, currentVersionId: deliverables.currentVersionId,
          version: {
            id: versions.id, versionNumber: versions.versionNumber, reviewStatus: versions.reviewStatus, processingStatus: versions.processingStatus,
            posterKey: versions.posterKey, durationFrames: versions.durationFrames, fpsNum: versions.fpsNum, fpsDen: versions.fpsDen,
          },
        })
        .from(deliverables)
        .leftJoin(
          versions,
          and(
            eq(versions.deliverableId, deliverables.id),
            or(eq(versions.id, deliverables.currentVersionId), inArray(versions.id, versionIdsOf(refs))),
            isNull(versions.deletedAt),
            not(eq(versions.processingStatus, "trashed")),
          ),
        )
        .where(and(inArray(deliverables.id, idsOf(refs)), isNull(deliverables.deletedAt)));
      return async ({ id, versionId }) => {
        const own = rows.filter((row) => row.id === id);
        const [video] = own;
        if (!video) return null;
        const version = own.find((row) => row.version?.id === (versionId ?? video.currentVersionId))?.version ?? null;
        if (versionId !== undefined && !version) return null;
        return {
          id,
          projectId: video.projectId,
          name: video.name,
          version: version && {
            id: version.id,
            versionNumber: version.versionNumber,
            reviewStatus: version.reviewStatus,
            processingStatus: version.processingStatus,
            durationMs: durationMsOf(version),
          },
          posterUrl: await signed(derivedKeyOrNull(version?.posterKey, repo.workspaceId)),
          playable: version?.processingStatus === "ready",
        };
      };
    },

    script: async (refs) => {
      const rows = await repo
        .select({
          id: scripts.id, projectId: scripts.projectId, title: scripts.title, productionStatus: scripts.productionStatus, archivedAt: scripts.archivedAt,
          version: { id: scriptVersions.id, versionNumber: scriptVersions.versionNumber, label: scriptVersions.label, reviewStatus: scriptVersions.reviewStatus },
        })
        .from(scripts)
        .leftJoin(scriptVersions, and(eq(scriptVersions.scriptId, scripts.id), inArray(scriptVersions.id, versionIdsOf(refs))))
        .where(and(inArray(scripts.id, idsOf(refs)), isNull(scripts.deletedAt)));
      // Whole documents: read only when one of their blocks is asked for.
      // A block with no version is of the script as last saved. Only those who may open it get here.
      const drafted = idsOf(refs.filter((ref) => ref.blockId !== undefined && ref.versionId === undefined));
      const states = drafted.length === 0 ? [] : await repo.select({ id: scripts.id, bytes: scripts.yjsStateBin, base64: scripts.yjsState }).from(scripts).where(inArray(scripts.id, drafted));
      const live = new Map(states.map((row) => [row.id, readable(row.bytes, row.base64)]));
      const inside = versionIdsOf(refs.filter((ref) => ref.blockId !== undefined));
      const documents = inside.length === 0 ? [] : await repo.select({ id: scriptVersions.id, content: scriptVersions.content }).from(scriptVersions).where(inArray(scriptVersions.id, inside));
      const blocks = new Map(documents.map(({ id, content }) => [id, new Map([...eachScriptBlock((content ?? []) as ScriptBlock[])].map((block) => [block.id, block]))]));
      return ({ id, versionId, blockId }) => {
        const own = rows.filter((row) => row.id === id);
        const [script] = own;
        if (!script) return null;
        const version = versionId === undefined ? null : (own.find((row) => row.version?.id === versionId)?.version ?? null);
        if (versionId !== undefined && !version) return null;
        if (blockId !== undefined && versionId === undefined) {
          const draft = live.get(id)?.get(blockId);
          if (!draft) return null;
          const { projectId, title, productionStatus, archivedAt } = script;
          return { id, projectId, title, productionStatus, isArchived: archivedAt !== null, version, block: draft };
        }
        const found = blockId === undefined ? null : blocks.get(versionId!)?.get(blockId);
        if (found === undefined) return null;
        const { projectId, title, productionStatus, archivedAt } = script;
        return { id, projectId, title, productionStatus, isArchived: archivedAt !== null, version, block: found && { id: found.id, type: found.type, text: scriptBlockText(found) } };
      };
    },
  };
}

export function createReferenceRoutes(deps: ReferenceRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.post("/api/v1/workspace/references/resolve", { schema: { body: resolveReferencesSchema } }, async (request): Promise<{ items: ResolvedReference[] }> => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const { refs } = request.body;
      const of = (kind: ReferenceKind) => refs.filter((ref) => ref.kind === kind);
      // A frame is judged by its board, so the boards of the frames asked for are read first.
      const frameIds = idsOf(of("storyboard_frame"));
      const boardOf = new Map(
        frameIds.length === 0
          ? []
          : (await repo.select({ id: storyboardFrames.id, storyboardId: storyboardFrames.storyboardId }).from(storyboardFrames).where(inArray(storyboardFrames.id, frameIds))).map((row) => [row.id, row.storyboardId]),
      );
      const policy = await authz.load({
        storyboardIds: [...new Set(boardOf.values())],
        commentIds: idsOf(of("comment")),
        taskIds: idsOf(of("task")),
        projectFileIds: idsOf(of("project_file")),
        deliverableIds: idsOf(of("deliverable")),
        versionIds: versionIdsOf(of("deliverable")),
        scriptIds: idsOf(of("script")),
        scriptVersionIds: versionIdsOf(of("script")),
      });
      authz.assert(policy, { kind: "workspace", id: repo.workspaceId }, "view_studio");

      // The library is the whole team's: there is nothing more to ask of an item than that it exists.
      const mayView = (ref: Reference) => {
        if (ref.kind === "library_item") return true;
        const resources: ResourceRef[] = ref.kind === "storyboard_frame" ? [{ kind: "storyboard", id: boardOf.get(ref.id) ?? "" }] : REFERS_TO[ref.kind](ref);
        return resources.every((resource) => authorize(policy, resource, "view").allow);
      };
      const allowed = refs.filter(mayView);
      const load = loaders(repo, deps.storage);
      const show = new Map<ReferenceKind, Shown<ReferenceKind>>(
        await Promise.all(
          [...new Set(allowed.map((ref) => ref.kind))].map(async (kind) => [kind, (await load[kind](allowed.filter((ref) => ref.kind === kind))) as Shown<ReferenceKind>] as const),
        ),
      );
      const items = await Promise.all(
        refs.map(async (ref) => {
          const view = allowed.includes(ref) ? await show.get(ref.kind)!(ref) : null;
          return (view === null ? { available: false } : { available: true, kind: ref.kind, view }) as ResolvedReference;
        }),
      );
      return { items };
    });
  };
}
