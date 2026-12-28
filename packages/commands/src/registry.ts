/** The things that can be under review, and the one place that tells them apart. */
import { eq, reviewRequests, type ScopedRepository } from "@repo/db";
import { ReviewNotFoundError } from "./errors.js";
import type { VideoReviewChain } from "./lock.js";
import { scriptSubject, type ScriptReviewChain } from "./script-subject.js";
import { storyboardSubject, type StoryboardReviewChain } from "./storyboard-subject.js";
import type { SubjectAdapter } from "./subject.js";
import { videoSubject } from "./video-subject.js";

export type ReviewChain = VideoReviewChain | ScriptReviewChain | StoryboardReviewChain;
export type SubjectKind = ReviewChain["kind"];
export type ChainOf<Kind extends SubjectKind> = Extract<ReviewChain, { readonly kind: Kind }>;

const SUBJECTS: { readonly [Kind in SubjectKind]: SubjectAdapter<ChainOf<Kind>> } = {
  version: videoSubject,
  script_version: scriptSubject,
  storyboard_version: storyboardSubject,
};

/** The adapter of this chain's kind. The compiler cannot tie the two together, so it is said here and nowhere else. */
export const subjectOf = <Chain extends ReviewChain>(chain: { readonly kind: SubjectKind }): SubjectAdapter<Chain> =>
  SUBJECTS[chain.kind] as unknown as SubjectAdapter<Chain>;

/** Locks what the request is about, or this version of this kind, in the order every command uses. */
export async function lockSubject(tx: ScopedRepository, key: { readonly requestId: string }): Promise<ReviewChain>;
export async function lockSubject<Kind extends SubjectKind>(
  tx: ScopedRepository,
  key: { readonly kind: Kind; readonly versionId: string },
): Promise<ChainOf<Kind>>;
export async function lockSubject(
  tx: ScopedRepository,
  key: { readonly requestId: string } | { readonly kind: SubjectKind; readonly versionId: string },
): Promise<ReviewChain> {
  if ("kind" in key) return subjectOf(key).lockChain(tx, { versionId: key.versionId });
  // A request never changes its subject, so its kind may be read before anything is locked.
  const [found] = await tx.select({ kind: reviewRequests.subjectKind }).from(reviewRequests).where(eq(reviewRequests.id, key.requestId)).limit(1);
  if (!found) throw new ReviewNotFoundError("review_request");
  return subjectOf(found).lockChain(tx, key);
}
