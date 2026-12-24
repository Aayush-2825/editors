/**
 * A restore and the purge of one item, in both orders (HUB-PLAN §8): the
 * restored row keeps its files, or the restore answers 404. Never a live row
 * whose objects are gone.
 */
import { purgeWorkspace, type PurgedMedia } from "@repo/commands";
import { createRepository, deliverables, eq, versions } from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, assign, makeProject, startHierarchyHarnessWith, userIds } from "../test/hierarchy-harness.js";
import { handle, stopHarness } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";

/** Past any purge date, while the restore still takes the item as waiting. */
const LATER = () => new Date(Date.now() + 90 * 86_400_000);

beforeAll(async () => {
  await startHierarchyHarnessWith(createFakeStorage());
}, 90_000);
afterAll(stopHarness);

async function deletedVideo() {
  const projectId = await makeProject({ clientId: null });
  await assign("editor", projectId);
  const id = `race-${projectId}`;
  await handle.db.insert(deliverables).values({ id, workspaceId: "a", projectId, name: "Cut", createdById: userIds.editor });
  await handle.db.insert(versions).values({ id: `${id}-v`, workspaceId: "a", deliverableId: id, versionNumber: 1, originalKey: `workspaces/a/uploads/${id}/original`, uploadedBy: userIds.editor });
  expect((await as("pm", "DELETE", `/videos/assets/${id}`)).statusCode).toBe(200);
  return id;
}

function purge(taken: string[]) {
  const repo = createRepository(handle.db).systemScope("a", "purge race");
  return purgeWorkspace(repo, async (media: PurgedMedia) => void taken.push(...media.ids), LATER());
}

describe("restore × purge", () => {
  const rows = (id: string) => handle.db.select().from(deliverables).where(eq(deliverables.id, id));
  const race = async <A, B>(id: string, first: () => PromiseLike<A>, second: () => PromiseLike<B>) =>
    inOrder({ table: "deliverables", id }, first, second);

  it("restore first: the video is live and keeps its files", async () => {
    const id = await deletedVideo();
    const taken: string[] = [];
    const [restored] = await race(id, () => as("pm", "POST", `/videos/assets/${id}/restore`), () => purge(taken));
    expect(restored.statusCode, restored.body).toBe(200);
    expect(taken).not.toContain(`${id}-v`);
    expect((await rows(id))[0]).toMatchObject({ deletedAt: null });
  });

  it("purge first: the files and the row are gone, and the restore is 404", async () => {
    const id = await deletedVideo();
    const taken: string[] = [];
    const [, restored] = await race(id, () => purge(taken), () => as("pm", "POST", `/videos/assets/${id}/restore`));
    expect(restored.statusCode, restored.body).toBe(404);
    expect(taken).toContain(`${id}-v`);
    expect(await rows(id)).toEqual([]);
  });
});
