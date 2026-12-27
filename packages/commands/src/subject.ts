/**
 * What the review engine does not know about the thing under review (STORYBOARDS-PLAN §5.1).
 * The engine judges the request and closes it; the subject says which rows hold the
 * version, whom a decision pays and what else moves. Only a video version ever moves a
 * task or pays an editor (D6). The subjects there are: `registry.ts`.
 */
import type { reviewRequests, ScopedRepository } from "@repo/db";
import type { VersionReviewContext, VersionReviewStatus } from "@repo/domain";
import type { EarningOutcome, EventPayload } from "@repo/events";
import type { ReviewAuditSource } from "./audit.js";
import type { ChainKey, RequestRow } from "./lock.js";
import type { taskSnapshot } from "./task.js";

/** The rows one review command holds, whatever is reviewed. */
export interface SubjectChain {
  readonly kind: string;
  readonly request: RequestRow | null;
  readonly version: {
    readonly id: string;
    readonly reviewStatus: VersionReviewStatus;
    readonly isClientVisible: boolean;
    readonly rowVersion: number;
  };
}

/** The columns by which a request names its subject (`rr_subject_check`). */
export type SubjectColumns = Pick<
  typeof reviewRequests.$inferInsert,
  "projectId" | "subjectKind" | "deliverableId" | "versionId" | "scriptId" | "scriptVersionId" | "storyboardId" | "storyboardVersionId"
>;

/** The ids every review event carries. */
export type ReviewRef = Pick<
  EventPayload<"review.cancelled">,
  "requestId" | "projectId" | "deliverableId" | "versionId" | "taskId" | "subject"
>;

/** Where a version is kept, before or under its locks. Without a project nothing is reviewed. */
export interface SubjectPlace {
  readonly containerId: string;
  readonly projectId: string | null;
  readonly isArchived: boolean;
  /** Who made the version: never a reviewer of it (§5.5, separation of duties). Null once their account is gone. */
  readonly madeBy: string | null;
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
  /** The live version's place, read without a lock; null when there is none. */
  locate(tx: ScopedRepository, versionId: string): Promise<SubjectPlace | null>;
  place(chain: Chain): SubjectPlace;
  /** What the review machine asks before a request may open. */
  openContext(chain: Chain): VersionReviewContext;
  columns(chain: Chain): SubjectColumns;
  ref(request: Pick<RequestRow, "id">, chain: Chain): ReviewRef;
  /** The one write to the version's row; the engine has asked the machine. */
  moveVersion(
    tx: ScopedRepository,
    chain: Chain,
    set: { readonly reviewStatus: VersionReviewStatus; readonly isClientVisible?: true },
  ): Promise<Chain["version"]>;
  /** The container mirrors its newest version's status; returns the chain with the container as it is now. */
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
