/** The things that can be under review, and the one place that tells them apart. */
import { eq, reviewRequests, type ScopedRepository } from "@repo/db";
import { ReviewNotFoundError } from "./errors.js";
import type { VideoReviewChain } from "./lock.js";
import { scriptSubject, type ScriptReviewChain } from "./script-subject.js";
import type { SubjectAdapter } from "./subject.js";
import { videoSubject } from "./video-subject.js";

export type ReviewChain = VideoReviewChain | ScriptReviewChain;
export type SubjectKind = ReviewChain["kind"];
export type ChainOf<Kind extends SubjectKind> = Extract<ReviewChain, { readonly kind: Kind }>;

const SUBJECTS: { readonly [Kind in SubjectKind]: SubjectAdapter<ChainOf<Kind>> } = {
  version: videoSubject,
  script_version: scriptSubject,
};

/** The adapter of this chain's kind. The compiler cannot tie the two together, so it is said here and nowhere else. */
export const subjectOf = <Chain extends ReviewChain>(chain: { readonly kind: SubjectKind }): SubjectAdapter<Chain> =>
  SUBJECTS[chain.kind] as unknown as SubjectAdapter<Chain>;

const hasAdapter = (kind: string): kind is SubjectKind => Object.hasOwn(SUBJECTS, kind);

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
  // No command opens a board's review yet, so a kind without an adapter has no request to find.
  if (!found || !hasAdapter(found.kind)) throw new ReviewNotFoundError("review_request");
  return subjectOf({ kind: found.kind }).lockChain(tx, key);
}
