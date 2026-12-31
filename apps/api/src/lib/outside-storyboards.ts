/**
 * What clients and guests receive of boards (STORYBOARDS-PLAN §3, §5): a published version shown
 * to them, its frames with their renditions, and the notes written to them. Every object comes
 * from `toClientView` / `toGuestView`, which ask `authorize`.
 */
import { loadViewData, toClientView, toGuestView, type ClientStoryboardCommentView } from "@repo/authz";
import { inArray, storyboardExports, storyboardImages, type ScopedRepository } from "@repo/db";
import { getQuantizedPresignTtl, type StorageClient } from "@repo/storage";
import type { RequestAuthz } from "../middleware/authz.js";

const viewOf = ({ actor }: RequestAuthz) => {
  if (actor.kind === "client") return toClientView;
  if (actor.kind === "guest") return toGuestView;
  throw new Error(`An outside view of a board was asked for a ${actor.kind}.`);
};
const present = <T>(value: T | null): value is T => value !== null;

async function signedImages(repo: ScopedRepository, imageIds: readonly string[], storage: StorageClient | undefined) {
  const rows = imageIds.length === 0 ? [] : await repo.select().from(storyboardImages).where(inArray(storyboardImages.id, [...imageIds]));
  const signed = async (key: string | null) => (key && storage ? storage.presignGetObject(key, getQuantizedPresignTtl()) : null);
  return new Map(
    await Promise.all(
      rows.map(async ({ id, width, height, displayObjectKey, thumbObjectKey }) => [id, { width, height, displayUrl: await signed(displayObjectKey), thumbUrl: await signed(thumbObjectKey) }] as const),
    ),
  );
}

/** These versions without their frames, in this order; one they may not see is left out. */
export async function outsideStoryboardVersions(authz: RequestAuthz, versionIds: readonly string[], projectIds: readonly string[] = []) {
  const refs = { storyboardVersionIds: versionIds, projectIds };
  const [policy, data] = await Promise.all([authz.load(refs), loadViewData(authz.repo, refs)]);
  const view = viewOf(authz);
  return {
    versions: versionIds.map((id) => view.storyboardVersion(policy, data, id)).filter(present),
    projectOf: (id: string) => {
      const project = view.project(policy, data, id);
      return project && { id: project.id, name: project.name };
    },
  };
}

/** The version with its frames as its own page shows it, or null for one they may not see. */
export async function outsideStoryboardVersion(authz: RequestAuthz, versionId: string, storage: StorageClient | undefined) {
  const refs = { storyboardVersionIds: [versionId] };
  const [policy, data] = await Promise.all([authz.load(refs), loadViewData(authz.repo, refs)]);
  const view = viewOf(authz);
  const version = view.storyboardVersion(policy, data, versionId);
  if (!version) return null;
  const images = await signedImages(authz.repo, data.storyboardFrames.flatMap((frame) => frame.imageId ?? []), storage);
  return { ...version, frames: view.storyboardFrames(policy, data, versionId, images) };
}

/** These notes, in this order. `frames` are the ones the same reader is given. */
export async function outsideStoryboardComments(authz: RequestAuthz, commentIds: readonly string[], frames: readonly { id: string }[]): Promise<ClientStoryboardCommentView[]> {
  if (commentIds.length === 0) return [];
  const refs = { commentIds };
  const [policy, data] = await Promise.all([authz.load(refs), loadViewData(authz.repo, refs)]);
  const [view, shown] = [viewOf(authz), new Set(frames.map((frame) => frame.id))];
  return commentIds.map((id) => view.storyboardComment(policy, data, id, shown)).filter(present);
}

/** An export as whoever asked for it sees it: never who that was. */
export async function storyboardExportWire(row: typeof storyboardExports.$inferSelect, storage: StorageClient | undefined, life?: number) {
  const { id, storyboardId, storyboardVersionId, audience, layout, status, objectKey, expiresAt } = row;
  const url = status === "ready" && objectKey && storage ? await storage.presignGetObject(objectKey, life ?? getQuantizedPresignTtl()) : null;
  return { id, storyboardId, versionId: storyboardVersionId, audience, layout, status, expiresAt, url };
}
