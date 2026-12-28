/**
 * A published version of a storyboard under review (STORYBOARDS-PLAN §3). Like a script's: its
 * publisher made it, it is always complete, the client may be asked without the team's
 * approval, and it never pays anyone nor moves a task.
 */
import { and, desc, eq, isNull, projects, reviewRequests, storyboards, storyboardVersions, type ScopedRepository } from "@repo/db";
import { ReviewNotFoundError } from "./errors.js";
import type { ChainKey, RequestRow } from "./lock.js";
import type { SubjectAdapter } from "./subject.js";

export type ReviewedStoryboardRow = typeof storyboards.$inferSelect;
export type ReviewedStoryboardVersionRow = typeof storyboardVersions.$inferSelect;

export interface StoryboardReviewChain {
  readonly kind: "storyboard_version";
  readonly storyboard: ReviewedStoryboardRow;
  /** The locked request: the one asked for, else the version's open request. */
  readonly request: RequestRow | null;
  readonly version: ReviewedStoryboardVersionRow;
  readonly task: null;
}

/** Board → request → version, each `FOR UPDATE` (MASTER §5). */
async function lockStoryboardChain(tx: ScopedRepository, key: ChainKey): Promise<StoryboardReviewChain> {
  const [found] =
    "requestId" in key
      ? await tx.select({ storyboardId: reviewRequests.storyboardId, versionId: reviewRequests.storyboardVersionId }).from(reviewRequests).where(eq(reviewRequests.id, key.requestId)).limit(1)
      : await tx.select({ storyboardId: storyboardVersions.storyboardId, versionId: storyboardVersions.id }).from(storyboardVersions).where(eq(storyboardVersions.id, key.versionId)).limit(1);
  if (!found?.storyboardId || !found.versionId) throw new ReviewNotFoundError("requestId" in key ? "review_request" : "storyboard_version");
  const { storyboardId, versionId } = found;

  const [storyboard] = await tx.select().from(storyboards).where(eq(storyboards.id, storyboardId)).limit(1).for("update");
  if (!storyboard || storyboard.deletedAt !== null) throw new ReviewNotFoundError("storyboard");
  const [project] = await tx.select({ deletedAt: projects.deletedAt }).from(projects).where(eq(projects.id, storyboard.projectId)).limit(1);
  if (project?.deletedAt !== null) throw new ReviewNotFoundError("storyboard");

  const [request] = await tx
    .select()
    .from(reviewRequests)
    .where("requestId" in key ? eq(reviewRequests.id, key.requestId) : and(eq(reviewRequests.storyboardVersionId, versionId), eq(reviewRequests.status, "open")))
    .limit(1)
    .for("update");
  const [version] = await tx.select().from(storyboardVersions).where(eq(storyboardVersions.id, versionId)).limit(1).for("update");
  if (!version) throw new ReviewNotFoundError("storyboard_version");
  return { kind: "storyboard_version", storyboard, request: request ?? null, version, task: null };
}

/** The board mirrors its newest published version. The caller holds its row. */
export async function syncStoryboardStatus(tx: ScopedRepository, storyboardId: string): Promise<ReviewedStoryboardRow | null> {
  const [storyboard] = await tx.select().from(storyboards).where(eq(storyboards.id, storyboardId)).limit(1);
  const [newest] = await tx
    .select({ reviewStatus: storyboardVersions.reviewStatus })
    .from(storyboardVersions)
    .where(eq(storyboardVersions.storyboardId, storyboardId))
    .orderBy(desc(storyboardVersions.versionNumber))
    .limit(1);
  if (!storyboard || !newest || newest.reviewStatus === storyboard.status) return storyboard ?? null;
  return tx.updateVersioned(storyboards, {
    id: storyboard.id,
    expectedRowVersion: storyboard.rowVersion,
    set: { status: newest.reviewStatus, updatedAt: new Date() },
  });
}

export const storyboardSubject: SubjectAdapter<StoryboardReviewChain> = {
  lockChain: lockStoryboardChain,

  async locate(tx, versionId) {
    const [found] = await tx
      .select({ containerId: storyboards.id, projectId: storyboards.projectId, archivedAt: storyboards.archivedAt, madeBy: storyboardVersions.publishedById })
      .from(storyboardVersions)
      .innerJoin(storyboards, eq(storyboards.id, storyboardVersions.storyboardId))
      .where(and(eq(storyboardVersions.id, versionId), isNull(storyboards.deletedAt)))
      .limit(1);
    if (!found) return null;
    const { archivedAt, ...place } = found;
    return { ...place, isArchived: archivedAt !== null };
  },

  place: ({ storyboard, version }) => ({
    containerId: storyboard.id,
    projectId: storyboard.projectId,
    isArchived: storyboard.archivedAt !== null,
    madeBy: version.publishedById,
  }),

  openContext: () => ({ processingStatus: "ready", requireInternalReview: false }),

  columns: ({ storyboard, version }) => ({ projectId: storyboard.projectId, subjectKind: "storyboard_version", storyboardId: storyboard.id, storyboardVersionId: version.id }),

  ref: (request, { storyboard, version }) => ({
    requestId: request.id,
    projectId: storyboard.projectId,
    deliverableId: null,
    versionId: null,
    taskId: null,
    subject: { kind: "storyboard_version", containerId: storyboard.id, versionId: version.id },
  }),

  moveVersion: (tx, { version }, set) => tx.updateVersioned(storyboardVersions, { id: version.id, expectedRowVersion: version.rowVersion, set }),

  async syncMirror(tx, chain) {
    return { ...chain, storyboard: (await syncStoryboardStatus(tx, chain.storyboard.id)) ?? chain.storyboard };
  },

  mirrorChange: (before, after) => ({ storyboard: { from: before.storyboard.status, to: after.storyboard.status } }),

  afterChange: async () => undefined,
  afterComplete: async () => null,
  task: async () => null,
};
