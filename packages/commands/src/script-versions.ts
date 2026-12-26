/** A script's newer version takes the place of the older ones, as a ready video version does (D7). */
import { and, eq, not, publishedScriptVersion, reviewRequests, scripts, scriptVersions, type ScopedRepository } from "@repo/db";
import type { ReviewAuditSource } from "./audit.js";
import { supersedeVersion } from "./complete.js";
import { reviewedScriptColumns, reviewedVersionColumns, syncScriptStatus } from "./script-subject.js";

/**
 * In the transaction that published `by`, under the lock of its script: every older published
 * version that is not at its end is superseded, with its open request, and the script mirrors
 * the new one. Returns the requests it closed.
 */
export async function replaceScriptVersions(
  tx: ScopedRepository,
  by: { readonly id: string; readonly scriptId: string },
  source: ReviewAuditSource,
): Promise<string[]> {
  const [script] = await tx.select(reviewedScriptColumns).from(scripts).where(eq(scripts.id, by.scriptId)).limit(1).for("update");
  if (!script) return [];
  const requests = await tx
    .select()
    .from(reviewRequests)
    .where(and(eq(reviewRequests.scriptId, script.id), eq(reviewRequests.status, "open")))
    .orderBy(reviewRequests.id)
    .for("update");
  const older = await tx
    .select(reviewedVersionColumns)
    .from(scriptVersions)
    .where(and(eq(scriptVersions.scriptId, script.id), publishedScriptVersion(), not(eq(scriptVersions.id, by.id))))
    .orderBy(scriptVersions.id)
    .for("update");
  const closed: string[] = [];
  for (const version of older) {
    const request = requests.find((candidate) => candidate.scriptVersionId === version.id) ?? null;
    const { requestId } = await supersedeVersion(tx, { kind: "script_version", script, request, version, task: null }, by.id, source);
    if (requestId) closed.push(requestId);
  }
  await syncScriptStatus(tx, script.id);
  return closed;
}
