/**
 * An earning and a share link name their project, so inserting one locks the
 * project through its foreign key. A delete of the project holds that row first
 * and then waits for the work, so a command that may insert one takes the project
 * first too (MASTER §5). FOR KEY SHARE waits for a delete and for nothing else.
 */
import { and, deliverables, inArray, isNull, projects, reviewRequests, type ScopedRepository } from "@repo/db";

/** Locks the projects of this work, in ascending id; returns the ids that still exist, deleted ones left out. */
export async function lockProjectsOf(
  tx: ScopedRepository,
  of: { readonly deliverableIds: readonly string[] } | { readonly requestId: string } | { readonly projectId: string } | { readonly projectIds: readonly string[] },
): Promise<string[]> {
  const wanted =
    "projectId" in of
      ? [of.projectId]
      : "projectIds" in of
        ? [...of.projectIds]
        : "requestId" in of
          ? tx.select({ id: reviewRequests.projectId }).from(reviewRequests).where(inArray(reviewRequests.id, [of.requestId]))
          : tx.select({ id: deliverables.projectId }).from(deliverables).where(inArray(deliverables.id, [...of.deliverableIds]));
  const rows = await tx.select({ id: projects.id }).from(projects).where(and(inArray(projects.id, wanted), isNull(projects.deletedAt))).orderBy(projects.id).for("key share");
  return rows.map((row) => row.id);
}
