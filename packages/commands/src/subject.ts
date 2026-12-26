/**
 * What the review engine does not know about the thing under review (STORYBOARDS-PLAN §5.1).
 * The engine judges the request and closes it; the subject says which rows hold the
 * version, whom a decision pays and what else moves. A video version is the only subject
 * so far; it is the only one that ever moves a task or pays an editor (D6).
 */
import type { ScopedRepository } from "@repo/db";
import type { VersionReviewContext, VersionReviewStatus } from "@repo/domain";
import type { EarningOutcome } from "@repo/events";
import type { ReviewAuditSource } from "./audit.js";
import type { ChainKey, RequestRow, ReviewChain } from "./lock.js";
import type { taskSnapshot } from "./task.js";
import { videoSubject } from "./video-subject.js";

/** The rows one review command holds, whatever is reviewed. */
export interface SubjectChain {
  readonly kind: string;
  readonly request: RequestRow | null;
  readonly version: { readonly id: string; readonly reviewStatus: VersionReviewStatus; readonly rowVersion: number };
}

/** The columns by which a request names its subject. */
export interface SubjectColumns {
  readonly projectId: string;
  readonly deliverableId: string;
  readonly versionId: string;
}

/** The ids every review event carries. */
export interface ReviewRef extends SubjectColumns {
  readonly requestId: string;
  readonly taskId: string | null;
}

export type TaskSnapshot = Awaited<ReturnType<typeof taskSnapshot>>;

export interface Completion {
  readonly outcome: "approved" | "changes_requested";
  readonly requestId: string;
  readonly isFinal: boolean;
  /** `completionPlan`: what the outcome asks of a task, if the subject has one. */
  readonly taskEffect: "request_changes" | "recompute";
}

export interface SubjectAdapter<Chain extends SubjectChain> {
  /** Container → request → version → what hangs below, each `FOR UPDATE` (MASTER §5). */
  lockChain(tx: ScopedRepository, key: ChainKey): Promise<Chain>;
  /** What the review machine asks before a request may open. */
  openContext(chain: Chain): VersionReviewContext;
  /** Who made the version: never a reviewer of it (§5.5, separation of duties). */
  madeBy(chain: Chain): string;
  columns(chain: Chain): SubjectColumns;
  ref(request: Pick<RequestRow, "id">, chain: Chain): ReviewRef;
  /** The one write to the version's row; the engine has asked the machine. */
  moveVersion(
    tx: ScopedRepository,
    chain: Chain,
    set: { readonly reviewStatus: VersionReviewStatus; readonly isClientVisible?: true },
  ): Promise<Chain["version"]>;
  /** The container mirrors its current version's status; returns the chain with the container as it is now. */
  syncMirror(tx: ScopedRepository, chain: Chain): Promise<Chain>;
  /** The container's move, for the audit row of a completion. */
  mirrorChange(before: Chain, after: Chain): Record<string, { readonly from: string; readonly to: string }>;
  /** A request opened or closed undecided: what follows from it outside the review. */
  afterChange(tx: ScopedRepository, chain: Chain, source: ReviewAuditSource): Promise<void>;
  /** A request completed: what follows from it, and what it paid. Null when nothing is ever paid. */
  afterComplete(tx: ScopedRepository, chain: Chain, completion: Completion, source: ReviewAuditSource): Promise<EarningOutcome>;
  /** The task shown in a command's answer. */
  task(tx: ScopedRepository, chain: Chain): Promise<TaskSnapshot>;
}

const SUBJECTS = { version: videoSubject } satisfies { [Kind in ReviewChain["kind"]]: SubjectAdapter<ReviewChain> };

export const subjectOf = (chain: Pick<ReviewChain, "kind">): SubjectAdapter<ReviewChain> => SUBJECTS[chain.kind];
