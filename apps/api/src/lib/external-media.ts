/**
 * What clients and guests receive for review media (§5.9): every object comes
 * from `toClientView` / `toGuestView`, which check `authorize` and pick fields.
 * Routes pass candidate ids; anything the caller may not see is left out.
 */
import { derivedKeyOrNull } from "./derived-keys.js";
import {
  authorize,
  loadViewData,
  toClientView,
  toGuestView,
  type ClientCommentView,
  type ClientDeliverableView,
  type ClientVersionView,
  type PolicyContext,
  type PolicyRefs,
  type ViewData,
} from "@repo/authz";
import { getQuantizedPresignTtl, type StorageClient } from "@repo/storage";
import { noteVersionsOpened } from "../commands/comments.js";
import type { RequestAuthz } from "../middleware/authz.js";

export interface ExternalRefs {
  readonly projectIds?: readonly string[];
  readonly deliverableIds: readonly string[];
  readonly versionIds: readonly string[];
  /** Also load the comments of these versions, which opens them. */
  readonly withComments?: boolean;
  /** One page of comments, in this order; their replies are counted wherever they are. Needs `opens`. */
  readonly commentIds?: readonly string[];
  /** The versions this answer shows on their own page. */
  readonly opens?: readonly string[];
}

const present = <T>(value: T | null): value is T => value !== null;

export interface ExternalMedia {
  readonly policy: PolicyContext;
  readonly data: ViewData;
  readonly deliverables: ClientDeliverableView[];
  readonly versions: ClientVersionView[];
  readonly comments: ClientCommentView[];
}

export async function externalMedia(
  authz: RequestAuthz,
  refs: ExternalRefs,
  storage?: StorageClient,
): Promise<ExternalMedia> {
  const { actor } = authz;
  if (actor.kind !== "client" && actor.kind !== "guest") {
    throw new Error(`External views were asked for a ${actor.kind}.`);
  }
  const opens = refs.opens ?? (refs.withComments ? refs.versionIds : []);
  if (refs.commentIds && opens.length === 0) throw new Error("Comments were asked for without the version they open.");
  // Before anything of it is read: a note may go back to the team only if this did not happen (Q7).
  await noteVersionsOpened(authz.repo, opens);
  const page = {
    projectIds: refs.projectIds,
    deliverableIds: refs.deliverableIds,
    versionIds: refs.versionIds,
    ...(refs.withComments ? { commentVersionIds: refs.versionIds } : {}),
    ...(refs.commentIds ? { commentIds: refs.commentIds } : {}),
  } satisfies PolicyRefs;
  const [policy, data] = await Promise.all([authz.load(page), loadViewData(authz.repo, page)]);
  const view = actor.kind === "client" ? toClientView : toGuestView;

  // Sign only after the version is known to be visible: a URL is access (§9.4).
  const posterUrls = new Map<string, string>();
  if (storage) {
    const ttl = getQuantizedPresignTtl();
    await Promise.all(
      refs.versionIds.map(async (id) => {
        const key = derivedKeyOrNull(data.versions.get(id)?.posterKey, authz.repo.workspaceId);
        if (key && authorize(policy, { kind: "version", id }, "view").allow) {
          posterUrls.set(id, await storage.presignGetObject(key, ttl));
        }
      }),
    );
  }

  // A page keeps its own order (the loaded rows include its replies, which are not of the page).
  const commentIds =
    refs.commentIds ??
    [...data.comments.values()]
      .sort((a, b) => (a.frame ?? 0) - (b.frame ?? 0) || a.createdAt.getTime() - b.createdAt.getTime())
      .map((row) => row.id);
  const comments = commentIds.map((id) => view.comment(policy, data, id)).filter(present);

  return {
    policy,
    data,
    deliverables: refs.deliverableIds.map((id) => view.deliverable(policy, data, id)).filter(present),
    versions: refs.versionIds.map((id) => view.version(policy, data, id, posterUrls)).filter(present),
    comments,
  };
}
