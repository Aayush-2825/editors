/** What the raw command suites share (FOLDERS-V2-AND-HIERARCHY-PLAN §7.1, §10). */
import { auditLogs, desc, eq, projectFiles, rawFolders } from "@repo/db/testing";
import { expect } from "vitest";
import { handle } from "./fixtures.js";
import type { as } from "./hierarchy-harness.js";
import { inOrder } from "./in-order.js";

export type Response = Awaited<ReturnType<typeof as>>;
export const outcome = (response: Response) =>
  response.statusCode < 300 ? response.statusCode : `${response.statusCode} ${(response.json() as { code: string }).code}`;

export const folderRow = async (id: string) => (await handle.db.select().from(rawFolders).where(eq(rawFolders.id, id)))[0]!;
export const fileRow = async (id: string) => (await handle.db.select().from(projectFiles).where(eq(projectFiles.id, id)))[0]!;
export const lastAudit = async (id: string) =>
  (await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, id)).orderBy(desc(auditLogs.createdAt)).limit(1))[0];

/** Every live item hangs from the root through live folders, at the depth it says. */
export async function expectSoundRaw(projectId: string) {
  const rows = (await handle.db.select().from(rawFolders).where(eq(rawFolders.projectId, projectId))).filter((row) => !row.deletedAt);
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const row of rows) {
    let steps = 1;
    for (let at = row; at.parentId !== null; at = byId.get(at.parentId)!, steps++) {
      expect(byId.has(at.parentId), "a live parent").toBe(true);
      expect(steps).toBeLessThanOrEqual(8);
    }
    expect(row.depth).toBe(steps);
  }
  for (const file of await handle.db.select().from(projectFiles).where(eq(projectFiles.projectId, projectId))) {
    if (!file.deletedAt && file.rawFolderId !== null) expect(byId.has(file.rawFolderId), "a live folder").toBe(true);
  }
}

/**
 * Both orders of two requests over the same fixture; `make` builds a new one for
 * each. They wait on the project's row unless `held` names another.
 */
export async function bothOrders<T extends { projectId: string }>(
  make: () => Promise<T>,
  a: (fixture: T) => PromiseLike<Response>,
  b: (fixture: T) => PromiseLike<Response>,
  held: (fixture: T) => Parameters<typeof inOrder>[0] = ({ projectId }) => ({ table: "projects", id: projectId, lock: "FOR NO KEY UPDATE" }),
) {
  const results: { fixture: T; a: string | number; b: string | number }[] = [];
  for (const aFirst of [true, false]) {
    const fixture = await make();
    const [x, y] = await inOrder(held(fixture), () => (aFirst ? a : b)(fixture), () => (aFirst ? b : a)(fixture));
    results.push({ fixture, a: outcome(aFirst ? x : y), b: outcome(aFirst ? y : x) });
    await expectSoundRaw(fixture.projectId);
  }
  return results as [(typeof results)[0], (typeof results)[0]];
}
