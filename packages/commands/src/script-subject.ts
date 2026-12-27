/**
 * A published version of a script under review (STORYBOARDS-PLAN §3). It differs from a
 * video: its publisher made it, it is always complete, the client may be asked
 * without the team's approval, and it never pays anyone nor moves a task.
 */
import { and, desc, eq, isNull, projects, publishedScriptVersion, reviewRequests, scripts, scriptVersions, type ScopedRepository } from "@repo/db";
import type { VersionReviewStatus } from "@repo/domain";
import type { ScriptApprovalStatus, ScriptProductionStatus } from "@repo/shared";
import { ReviewNotFoundError } from "./errors.js";
import type { ChainKey, RequestRow } from "./lock.js";
import type { SubjectAdapter } from "./subject.js";

/** Never the document: a script's row holds megabytes of it. */
export const reviewedScriptColumns = {
  id: scripts.id,
  projectId: scripts.projectId,
  title: scripts.title,
  approvalStatus: scripts.approvalStatus,
  productionStatus: scripts.productionStatus,
  archivedAt: scripts.archivedAt,
  deletedAt: scripts.deletedAt,
  rowVersion: scripts.rowVersion,
};
export const reviewedVersionColumns = {
  id: scriptVersions.id,
  scriptId: scriptVersions.scriptId,
  versionNumber: scriptVersions.versionNumber,
  reviewStatus: scriptVersions.reviewStatus,
  isClientVisible: scriptVersions.isClientVisible,
  createdByUserId: scriptVersions.createdByUserId,
  rowVersion: scriptVersions.rowVersion,
};
export type ReviewedScriptRow = Pick<typeof scripts.$inferSelect, keyof typeof reviewedScriptColumns>;
export type ReviewedScriptVersionRow = Pick<typeof scriptVersions.$inferSelect, keyof typeof reviewedVersionColumns>;

export interface ScriptReviewChain {
  readonly kind: "script_version";
  readonly script: ReviewedScriptRow;
  /** The locked request: the one asked for, else the version's open request. */
  readonly request: RequestRow | null;
  readonly version: ReviewedScriptVersionRow;
  readonly task: null;
}

/** Script → request → version, each `FOR UPDATE` (MASTER §5). A snapshot is no version to review. */
async function lockScriptChain(tx: ScopedRepository, key: ChainKey): Promise<ScriptReviewChain> {
  const [found] =
    "requestId" in key
      ? await tx.select({ scriptId: reviewRequests.scriptId, versionId: reviewRequests.scriptVersionId }).from(reviewRequests).where(eq(reviewRequests.id, key.requestId)).limit(1)
      : await tx.select({ scriptId: scriptVersions.scriptId, versionId: scriptVersions.id }).from(scriptVersions).where(eq(scriptVersions.id, key.versionId)).limit(1);
  if (!found?.scriptId || !found.versionId) throw new ReviewNotFoundError("requestId" in key ? "review_request" : "script_version");
  const { scriptId, versionId } = found;

  const [script] = await tx.select(reviewedScriptColumns).from(scripts).where(eq(scripts.id, scriptId)).limit(1).for("update");
  if (!script || script.deletedAt !== null) throw new ReviewNotFoundError("script");
  if (script.projectId !== null) {
    const [project] = await tx.select({ deletedAt: projects.deletedAt }).from(projects).where(eq(projects.id, script.projectId)).limit(1);
    if (project?.deletedAt !== null) throw new ReviewNotFoundError("script");
  }

  const [request] = await tx
    .select()
    .from(reviewRequests)
    .where("requestId" in key ? eq(reviewRequests.id, key.requestId) : and(eq(reviewRequests.scriptVersionId, versionId), eq(reviewRequests.status, "open")))
    .limit(1)
    .for("update");
  const [version] = await tx.select(reviewedVersionColumns).from(scriptVersions).where(and(eq(scriptVersions.id, versionId), publishedScriptVersion())).limit(1).for("update");
  if (!version) throw new ReviewNotFoundError("script_version");
  return { kind: "script_version", script, request: request ?? null, version, task: null };
}

const APPROVAL_OF: Record<VersionReviewStatus, ScriptApprovalStatus> = {
  draft: "draft",
  in_review: "in_review",
  changes_requested: "draft",
  internal_approved: "in_review",
  approved: "approved",
  superseded: "draft",
};

/** SCRIPTS-V2 §5.4: Approved is the reviews' to give and to take back; Shot and Edited are set by hand. */
function productionOf(now: ScriptProductionStatus, newest: VersionReviewStatus): ScriptProductionStatus {
  if (newest === "approved") return now === "idea" || now === "drafted" ? "approved" : now;
  return now === "approved" ? "drafted" : now;
}

/** The script mirrors its newest published version. The caller holds its row. */
export async function syncScriptStatus(tx: ScopedRepository, scriptId: string): Promise<ReviewedScriptRow | null> {
  const [script] = await tx.select(reviewedScriptColumns).from(scripts).where(eq(scripts.id, scriptId)).limit(1);
  const [newest] = await tx
    .select({ reviewStatus: scriptVersions.reviewStatus })
    .from(scriptVersions)
    .where(and(eq(scriptVersions.scriptId, scriptId), publishedScriptVersion()))
    .orderBy(desc(scriptVersions.versionNumber))
    .limit(1);
  if (!script || !newest) return script ?? null;
  const approvalStatus = APPROVAL_OF[newest.reviewStatus];
  const productionStatus = productionOf(script.productionStatus, newest.reviewStatus);
  if (approvalStatus === script.approvalStatus && productionStatus === script.productionStatus) return script;
  return tx.updateVersioned(scripts, {
    id: script.id,
    expectedRowVersion: script.rowVersion,
    set: { approvalStatus, productionStatus, updatedAt: new Date() },
  });
}

/** `rr_script_project_consistent`: a script under review is in a project, and stays in it. */
function projectOf({ script }: ScriptReviewChain): string {
  if (script.projectId === null) throw new Error(`Script ${script.id} is under review without a project.`);
  return script.projectId;
}

export const scriptSubject: SubjectAdapter<ScriptReviewChain> = {
  lockChain: lockScriptChain,

  async locate(tx, versionId) {
    const [found] = await tx
      .select({ containerId: scripts.id, projectId: scripts.projectId, archivedAt: scripts.archivedAt, madeBy: scriptVersions.createdByUserId })
      .from(scriptVersions)
      .innerJoin(scripts, eq(scripts.id, scriptVersions.scriptId))
      .where(and(eq(scriptVersions.id, versionId), publishedScriptVersion(), isNull(scripts.deletedAt)))
      .limit(1);
    if (!found) return null;
    const { archivedAt, ...place } = found;
    return { ...place, isArchived: archivedAt !== null };
  },

  place: ({ script, version }) => ({
    containerId: script.id,
    projectId: script.projectId,
    isArchived: script.archivedAt !== null,
    madeBy: version.createdByUserId,
  }),

  openContext: () => ({ processingStatus: "ready", requireInternalReview: false }),

  columns: (chain) => ({ projectId: projectOf(chain), subjectKind: "script_version", scriptId: chain.script.id, scriptVersionId: chain.version.id }),

  ref: (request, chain) => ({
    requestId: request.id,
    projectId: projectOf(chain),
    deliverableId: null,
    versionId: null,
    taskId: null,
    subject: { kind: "script_version", containerId: chain.script.id, versionId: chain.version.id },
  }),

  moveVersion: (tx, { version }, set) =>
    tx.updateVersioned(scriptVersions, { id: version.id, expectedRowVersion: version.rowVersion, set }),

  async syncMirror(tx, chain) {
    return { ...chain, script: (await syncScriptStatus(tx, chain.script.id)) ?? chain.script };
  },

  mirrorChange: (before, after) => ({ script: { from: before.script.approvalStatus, to: after.script.approvalStatus } }),

  afterChange: async () => undefined,
  afterComplete: async () => null,
  task: async () => null,
};
