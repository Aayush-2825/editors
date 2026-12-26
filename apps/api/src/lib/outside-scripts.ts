/**
 * What clients and guests receive of scripts (SCRIPTS-V2-PLAN §3): a published version that is
 * shown to them, its document cut to what they may read, and the notes written to them. Every
 * object comes from `toClientView` / `toGuestView`, which ask `authorize`.
 */
import { authorize, loadViewData, toClientView, toGuestView, type ClientScriptCommentView, type ClientScriptVersionView } from "@repo/authz";
import { eq, scriptVersions, type ScopedRepository } from "@repo/db";
import { eachScriptBlock, outsideScriptBlocks, scriptReferences, type ScriptBlock, type ScriptReference } from "@repo/shared";
import { ApiHttpError } from "./errors.js";
import type { RequestAuthz } from "../middleware/authz.js";

const viewOf = ({ actor }: RequestAuthz) => {
  if (actor.kind === "client") return toClientView;
  if (actor.kind === "guest") return toGuestView;
  throw new Error(`An outside view of a script was asked for a ${actor.kind}.`);
};
const present = <T>(value: T | null): value is T => value !== null;

const blockIdsOf = (blocks: readonly ScriptBlock[]): ReadonlySet<string> => new Set([...eachScriptBlock(blocks)].map((block) => block.id));

/** The videos a document stands on, by id. */
export function videosOf(blocks: readonly ScriptBlock[]) {
  const videos = scriptReferences(blocks).filter((reference) => reference.kind === "deliverable");
  const versionIds = videos.flatMap(({ versionId }) => versionId ?? []);
  return { deliverableIds: [...new Set(videos.map(({ id }) => id))], versionIds: [...new Set(versionIds)] };
}

/** A block kept from the reader answers as one that never was. */
export function assertBlock(shown: readonly ScriptBlock[], blockId: string | null): void {
  if (blockId !== null && !blockIdsOf(shown).has(blockId)) throw new ApiHttpError(422, "BLOCK_NOT_FOUND", "This part of the script was not found.");
}

/** The document as it was published: the team's alone. */
export async function wholeDocument(repo: ScopedRepository, versionId: string): Promise<ScriptBlock[]> {
  const [row] = await repo.select({ content: scriptVersions.content }).from(scriptVersions).where(eq(scriptVersions.id, versionId)).limit(1);
  return (row?.content ?? []) as ScriptBlock[];
}

/** The document of a version the caller has been allowed to `view`. A guest's link opens the script alone, so no video in it. */
export async function outsideDocument(authz: RequestAuthz, versionId: string): Promise<ScriptBlock[]> {
  const blocks = await wholeDocument(authz.repo, versionId);
  const videos = videosOf(blocks);
  if (authz.actor.kind !== "client" || videos.deliverableIds.length === 0) return outsideScriptBlocks(blocks, () => false);
  const policy = await authz.load(videos);
  const mayView = (kind: "deliverable" | "version", id: string) => authorize(policy, { kind, id }, "view").allow;
  const mayOpen = ({ id, versionId: version }: ScriptReference) =>
    mayView("deliverable", id) && (version === undefined || (policy.versions.get(version)?.deliverableId === id && mayView("version", version)));
  return outsideScriptBlocks(blocks, mayOpen);
}

/** These versions without their documents, in this order; one they may not see is left out. */
export async function outsideScriptVersions(authz: RequestAuthz, versionIds: readonly string[], projectIds: readonly string[] = []) {
  const refs = { scriptVersionIds: versionIds, projectIds };
  const [policy, data] = await Promise.all([authz.load(refs), loadViewData(authz.repo, refs)]);
  const view = viewOf(authz);
  return {
    versions: versionIds.map((id) => view.scriptVersion(policy, data, id)).filter(present),
    projectOf: (id: string | null) => {
      const project = id === null ? null : view.project(policy, data, id);
      return project && { id: project.id, name: project.name };
    },
  };
}

/** The version as its own page shows it, or null for one they may not see. */
export async function outsideScriptVersion(authz: RequestAuthz, versionId: string): Promise<(ClientScriptVersionView & { content: ScriptBlock[] }) | null> {
  const { versions: [version] } = await outsideScriptVersions(authz, [versionId]);
  return version ? { ...version, content: await outsideDocument(authz, versionId) } : null;
}

/** These notes, in this order. `content` is the document the same reader is given. */
export async function outsideScriptComments(authz: RequestAuthz, commentIds: readonly string[], content: readonly ScriptBlock[]): Promise<ClientScriptCommentView[]> {
  if (commentIds.length === 0) return [];
  const refs = { commentIds };
  const [policy, data] = await Promise.all([authz.load(refs), loadViewData(authz.repo, refs)]);
  const [view, blocks] = [viewOf(authz), blockIdsOf(content)];
  return commentIds.map((id) => view.scriptComment(policy, data, id, blocks)).filter(present);
}
