/** A board's newer version takes the place of the older ones, as a script's does. */
import { and, eq, not, reviewRequests, storyboards, storyboardVersions, type ScopedRepository } from "@repo/db";
import type { ReviewAuditSource } from "./audit.js";
import { supersedeVersion } from "./complete.js";
import { syncStoryboardStatus } from "./storyboard-subject.js";

/**
 * In the transaction that published `by`, under the lock of its board: open requests, then older
 * versions, each `FOR UPDATE` (STORYBOARDS-PLAN §4). Every older version that is not at its end
 * is superseded, with its open request. Returns the requests it closed.
 */
export async function replaceStoryboardVersions(
  tx: ScopedRepository,
  by: { readonly id: string; readonly storyboardId: string },
  source: ReviewAuditSource,
): Promise<string[]> {
  const [storyboard] = await tx.select().from(storyboards).where(eq(storyboards.id, by.storyboardId)).limit(1).for("update");
  if (!storyboard) return [];
  const requests = await tx
    .select()
    .from(reviewRequests)
    .where(and(eq(reviewRequests.storyboardId, storyboard.id), eq(reviewRequests.status, "open")))
    .orderBy(reviewRequests.id)
    .for("update");
  const older = await tx
    .select()
    .from(storyboardVersions)
    .where(and(eq(storyboardVersions.storyboardId, storyboard.id), not(eq(storyboardVersions.id, by.id))))
    .orderBy(storyboardVersions.id)
    .for("update");
  const closed: string[] = [];
  for (const version of older) {
    const request = requests.find((candidate) => candidate.storyboardVersionId === version.id) ?? null;
    const { requestId } = await supersedeVersion(tx, { kind: "storyboard_version", storyboard, request, version, task: null }, by.id, source);
    if (requestId) closed.push(requestId);
  }
  await syncStoryboardStatus(tx, storyboard.id);
  return closed;
}
