/**
 * What of a canvas someone outside the team may be shown (CANVAS-MODE-PLAN §7). One function
 * answers it, for publishing and again for every read of a publication: a card stands for
 * something a client can see at this moment, or it is not there.
 */
import {
  and,
  asc,
  canvases,
  canvasPublicationEdges,
  canvasPublicationItems,
  canvasPublicationShapes,
  canvasPublications,
  deliverables,
  desc,
  eq,
  inArray,
  isNull,
  not,
  publishedScriptVersion,
  scripts,
  scriptVersions,
  storyboardFrames,
  storyboardImages,
  storyboards,
  storyboardVersionFrames,
  storyboardVersions,
  versions,
  type ScopedRepository,
} from "@repo/db";
import { eachScriptBlock, outsideScriptBlocks, scriptBlockText, type CanvasExternalItem, type CanvasPublishedKind, type ScriptBlock } from "@repo/shared";
import { getQuantizedPresignTtl, type StorageClient } from "@repo/storage";
import { annotationWire } from "./canvas-annotations.js";
import { derivedKeyOrNull, ownObjectKeyOrNull } from "./derived-keys.js";

/** A card of the board or of a publication: the ids it holds, and nothing else. */
export interface CardRefs {
  readonly kind: string;
  readonly deliverableId: string | null;
  readonly versionId: string | null;
  readonly storyboardId: string | null;
  readonly storyboardVersionId?: string | null;
  readonly storyboardFrameId: string | null;
  readonly scriptId: string | null;
  readonly scriptVersionId?: string | null;
  readonly scriptBlockId: string | null;
}

/** A card that may be shown: the version it is shown at, and what is shown of it. */
export interface Shown {
  readonly kind: CanvasPublishedKind;
  readonly refs: {
    readonly deliverableId?: string;
    readonly versionId?: string;
    readonly storyboardId?: string;
    readonly storyboardVersionId?: string;
    readonly storyboardFrameId?: string;
    readonly scriptId?: string;
    readonly scriptVersionId?: string;
    readonly scriptBlockId?: string;
  };
  readonly view: (storage: StorageClient | undefined) => Promise<CanvasExternalItem["view"]>;
}

const unique = (ids: ReadonlyArray<string | null | undefined>) => [...new Set(ids.filter((id): id is string => Boolean(id)))];
const signed = async (storage: StorageClient | undefined, key: string | null) => (key && storage ? storage.presignGetObject(key, getQuantizedPresignTtl()) : null);

/**
 * Each card as a client of `projectId` may see it now, or null. A version the card names
 * (a publication's always does) is that one or nothing; otherwise the newest they may see.
 */
export async function shownOutside(repo: ScopedRepository, projectId: string, cards: readonly CardRefs[]): Promise<(Shown | null)[]> {
  const of = (kind: CanvasPublishedKind) => cards.filter((card) => card.kind === kind);
  const videoIds = unique(of("deliverable").map((card) => card.deliverableId));
  const boardIds = unique(of("storyboard_frame").map((card) => card.storyboardId));
  const scriptIds = unique(of("script_block").map((card) => card.scriptId));

  const videos =
    videoIds.length === 0
      ? []
      : await repo
          .select({ deliverableId: deliverables.id, name: deliverables.name, versionId: versions.id, versionNumber: versions.versionNumber, posterKey: versions.posterKey })
          .from(deliverables)
          .innerJoin(versions, eq(versions.deliverableId, deliverables.id))
          .where(
            and(
              inArray(deliverables.id, videoIds),
              eq(deliverables.projectId, projectId),
              isNull(deliverables.deletedAt),
              eq(deliverables.isArchived, false),
              eq(versions.isClientVisible, true),
              isNull(versions.deletedAt),
              not(eq(versions.processingStatus, "trashed")),
            ),
          )
          .orderBy(desc(versions.versionNumber));

  const frames =
    boardIds.length === 0
      ? []
      : await repo
          .select({
            storyboardId: storyboardVersions.storyboardId,
            storyboardVersionId: storyboardVersions.id,
            frameId: storyboardVersionFrames.frameId,
            shotNumber: storyboardVersionFrames.shotNumber,
            caption: storyboardVersionFrames.caption,
            imageKey: storyboardImages.displayObjectKey,
          })
          .from(storyboardVersionFrames)
          .innerJoin(storyboardVersions, eq(storyboardVersions.id, storyboardVersionFrames.storyboardVersionId))
          .innerJoin(storyboards, eq(storyboards.id, storyboardVersions.storyboardId))
          .innerJoin(storyboardFrames, eq(storyboardFrames.id, storyboardVersionFrames.frameId))
          .leftJoin(storyboardImages, eq(storyboardImages.id, storyboardVersionFrames.imageId))
          .where(
            and(
              inArray(storyboards.id, boardIds),
              inArray(storyboardVersionFrames.frameId, unique(of("storyboard_frame").map((card) => card.storyboardFrameId))),
              eq(storyboards.projectId, projectId),
              isNull(storyboards.deletedAt),
              isNull(storyboards.archivedAt),
              isNull(storyboardFrames.deletedAt),
              eq(storyboardVersions.isClientVisible, true),
            ),
          )
          .orderBy(desc(storyboardVersions.versionNumber));

  const documents =
    scriptIds.length === 0
      ? []
      : await repo
          .select({ scriptId: scriptVersions.scriptId, scriptVersionId: scriptVersions.id, content: scriptVersions.content })
          .from(scriptVersions)
          .innerJoin(scripts, eq(scripts.id, scriptVersions.scriptId))
          .where(
            and(
              inArray(scripts.id, scriptIds),
              eq(scripts.projectId, projectId),
              isNull(scripts.deletedAt),
              isNull(scripts.archivedAt),
              eq(scriptVersions.isClientVisible, true),
              publishedScriptVersion(),
            ),
          )
          .orderBy(desc(scriptVersions.versionNumber));
  // The blocks an outsider is given of each version; what it keeps back answers as not there.
  const blocks = documents.map((document) => ({
    ...document,
    byId: new Map([...eachScriptBlock(outsideScriptBlocks((document.content ?? []) as ScriptBlock[], () => false))].map((block) => [block.id, block])),
  }));

  return cards.map((card): Shown | null => {
    if (card.kind === "deliverable") {
      const row = videos.find((video) => video.deliverableId === card.deliverableId && (card.versionId === null || video.versionId === card.versionId));
      if (!row) return null;
      const { deliverableId, versionId, name, versionNumber } = row;
      return {
        kind: "deliverable",
        refs: { deliverableId, versionId },
        view: async (storage) => ({ deliverableId, versionId, name, versionNumber, posterUrl: await signed(storage, derivedKeyOrNull(row.posterKey, repo.workspaceId)) }),
      };
    }
    if (card.kind === "storyboard_frame") {
      const row = frames.find(
        (frame) => frame.storyboardId === card.storyboardId && frame.frameId === card.storyboardFrameId && (!card.storyboardVersionId || frame.storyboardVersionId === card.storyboardVersionId),
      );
      if (!row) return null;
      const { storyboardId, storyboardVersionId, frameId, shotNumber, caption } = row;
      return {
        kind: "storyboard_frame",
        refs: { storyboardId, storyboardVersionId, storyboardFrameId: frameId },
        view: async (storage) => ({ versionId: storyboardVersionId, shotNumber, caption, imageUrl: await signed(storage, ownObjectKeyOrNull(row.imageKey, repo.workspaceId)) }),
      };
    }
    if (card.kind === "script_block") {
      const row = blocks.find(
        (document) => document.scriptId === card.scriptId && (!card.scriptVersionId || document.scriptVersionId === card.scriptVersionId) && document.byId.has(card.scriptBlockId!),
      );
      if (!row) return null;
      const block = row.byId.get(card.scriptBlockId!)!;
      const { scriptId, scriptVersionId } = row;
      return {
        kind: "script_block",
        refs: { scriptId, scriptVersionId, scriptBlockId: block.id },
        view: async () => ({ versionId: scriptVersionId, type: block.type, text: scriptBlockText(block) }),
      };
    }
    return null;
  });
}

/** The publication the canvas of this project shows now; null when there is none or it was withdrawn. */
export async function currentPublication(repo: ScopedRepository, projectId: string) {
  const [row] = await repo
    .select({ id: canvasPublications.id, number: canvasPublications.number, publishedAt: canvasPublications.createdAt })
    .from(canvases)
    .innerJoin(canvasPublications, eq(canvasPublications.id, canvases.currentPublicationId))
    .where(and(eq(canvases.projectId, projectId), isNull(canvasPublications.withdrawnAt)));
  return row ?? null;
}

/** Its cards as they may be shown at this moment, by ordinal. */
export async function shownOfPublication(repo: ScopedRepository, projectId: string, publicationId: string) {
  const cards = await repo.select().from(canvasPublicationItems).where(eq(canvasPublicationItems.publicationId, publicationId)).orderBy(asc(canvasPublicationItems.ordinal));
  const shown = await shownOutside(repo, projectId, cards);
  return cards.flatMap((card, at) => (shown[at] ? [{ card, shown: shown[at] }] : []));
}

/**
 * Outsiders count the cards they are shown, 0 to k-1, so that no gap says one is missing.
 * This is a note's card by that count; a note on a card they are not shown loses card and pin.
 */
export function countedAmong(kept: readonly { card: { ordinal: number } }[]) {
  const places = new Map(kept.map(({ card }, at) => [card.ordinal, at]));
  return <T extends { ordinal: number | null }>(note: T): T => {
    if (note.ordinal === null) return note;
    const place = places.get(note.ordinal);
    return place === undefined ? { ...note, ordinal: null, ...("pin" in note ? { pin: null } : {}) } : { ...note, ordinal: place };
  };
}

/**
 * A publication as anyone outside reads it: a card they may no longer see is left out with
 * its arrows, and nothing says that it was there. With it, how its notes are to be counted.
 */
export async function readPublication(repo: ScopedRepository, projectId: string, publication: { id: string; number: number; publishedAt: Date }, storage: StorageClient | undefined) {
  const kept = await shownOfPublication(repo, projectId, publication.id);
  const items: CanvasExternalItem[] = await Promise.all(
    kept.map(async ({ card: { x, y, width, height }, shown }, ordinal) => ({ ordinal, kind: shown.kind, x, y, width, height, view: await shown.view(storage) })),
  );
  const drawn = await repo
    .select({ from: canvasPublicationEdges.fromOrdinal, to: canvasPublicationEdges.toOrdinal, style: canvasPublicationEdges.style })
    .from(canvasPublicationEdges)
    .where(eq(canvasPublicationEdges.publicationId, publication.id))
    .orderBy(asc(canvasPublicationEdges.fromOrdinal), asc(canvasPublicationEdges.toOrdinal));
  const places = new Map(kept.map(({ card }, at) => [card.ordinal, at]));
  const edges = drawn.flatMap(({ from, to, style }) => {
    const [a, b] = [places.get(from), places.get(to)];
    return a === undefined || b === undefined ? [] : [{ from: a, to: b, style }];
  });
  const layer = await repo.select().from(canvasPublicationShapes).where(eq(canvasPublicationShapes.publicationId, publication.id)).orderBy(asc(canvasPublicationShapes.ordinal));
  const annotations = annotationWire(layer, places);
  const { number, publishedAt } = publication;
  // Left out when there is none: a publication without the layer reads as it always did.
  return { wire: { number, publishedAt, items, edges, ...(annotations.length > 0 ? { annotations } : {}) }, counted: countedAmong(kept) };
}
