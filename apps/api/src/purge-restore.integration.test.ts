/**
 * A restore and the purge of one item, in both orders (HUB-PLAN §8): the
 * restored row keeps its files, or the restore answers 404. Never a live row
 * whose objects are gone.
 */
import { purgeWorkspace, type PurgedMedia } from "@repo/commands";
import {
  createRepository,
  deliverables,
  eq,
  projectContainers,
  projectFiles,
  projects,
  rawFolders,
  versions,
  waitForLockWaits,
} from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, assign, makeContainer, makeProject, makeRawFile, makeRawFolder, startHierarchyHarnessWith, userIds } from "../test/hierarchy-harness.js";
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

});

type Table = typeof projects | typeof deliverables | typeof versions | typeof projectFiles | typeof rawFolders | typeof projectContainers;
interface Item {
  table: Table;
  name: "projects" | "deliverables" | "versions" | "project_files" | "raw_folders" | "project_containers";
  id: string;
  /** The row the restore locks before it judges the item. */
  held: { name: Item["name"]; id: string };
  restore: () => ReturnType<typeof as>;
}

const gone = async (url: string) => expect((await as("pm", "DELETE", url)).statusCode).toBe(200);
const restoreAt = (url: string) => () => as("pm", "POST", `${url}/restore`);

const KINDS: Record<string, () => Promise<Item>> = {
  video: async () => {
    const id = await deletedVideo();
    return { table: deliverables, name: "deliverables", id, held: { name: "deliverables", id }, restore: restoreAt(`/videos/assets/${id}`) };
  },
  version: async () => {
    const projectId = await makeProject({ clientId: null });
    const video = `v-${projectId}`;
    const id = `${video}-1`;
    await handle.db.insert(deliverables).values({ id: video, workspaceId: "a", projectId, name: "Cut", createdById: userIds.editor });
    for (const [number, row] of [id, `${video}-2`].entries()) {
      await handle.db.insert(versions).values({ id: row, workspaceId: "a", deliverableId: video, versionNumber: number + 1, originalKey: `workspaces/a/uploads/${row}/original`, uploadedBy: userIds.editor });
    }
    await gone(`/videos/versions/${id}`);
    return { table: versions, name: "versions", id, held: { name: "deliverables", id: video }, restore: restoreAt(`/videos/versions/${id}`) };
  },
  "raw file": async () => {
    const projectId = await makeProject({ clientId: null });
    const id = await makeRawFile({ projectId });
    await gone(`/projects/${projectId}/raw/files/${id}?expectedRowVersion=0`);
    return { table: projectFiles, name: "project_files", id, held: { name: "project_files", id }, restore: restoreAt(`/projects/${projectId}/raw/files/${id}`) };
  },
  "raw folder": async () => {
    const projectId = await makeProject({ clientId: null });
    const { id } = await makeRawFolder({ projectId });
    await gone(`/projects/${projectId}/raw/folders/${id}?expectedRowVersion=0`);
    return { table: rawFolders, name: "raw_folders", id, held: { name: "raw_folders", id }, restore: restoreAt(`/projects/${projectId}/raw/folders/${id}`) };
  },
  project: async () => {
    const id = await makeProject({ clientId: null });
    await gone(`/projects/${id}`);
    return { table: projects, name: "projects", id, held: { name: "projects", id }, restore: restoreAt(`/projects/${id}`) };
  },
  container: async () => {
    const { id } = await makeContainer({ clientId: null });
    await gone(`/hierarchy/containers/${id}?expectedRowVersion=0`);
    return { table: projectContainers, name: "project_containers", id, held: { name: "project_containers", id }, restore: restoreAt(`/hierarchy/containers/${id}`) };
  },
};

const PAST = () => new Date(Date.now() - 2 * 3_600_000);
const LONG_AGO = () => new Date(Date.now() - 31 * 86_400_000);
const rowOf = async ({ table, id }: Item) => (await handle.db.select().from(table as typeof projects).where(eq((table as typeof projects).id, id)))[0]!;

describe("restore past purge_after", () => {
  it.each(Object.keys(KINDS))("is 404 for a %s, which stays deleted", async (kind) => {
    const item = await KINDS[kind]!();
    const table = item.table as typeof projects;
    await handle.db.update(table).set({ deletedAt: LONG_AGO(), purgeAfter: PAST() }).where(eq(table.id, item.id));
    const response = await item.restore();
    expect(response.statusCode, response.body).toBe(404);
    expect((await rowOf(item)).deletedAt).not.toBeNull();
  });

  // A container is judged under its client's roots, not under its row.
  it.each(Object.keys(KINDS).filter((kind) => kind !== "container"))("judges a %s under its lock, not as first read", async (kind) => {
    const item = await KINDS[kind]!();
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT id FROM ${item.held.name} WHERE id = $1 FOR UPDATE`, [item.held.id]);
      const restoring = Promise.resolve(item.restore());
      await waitForLockWaits(handle.pool, 1);
      // The thirty days run out while the restore waits.
      await client.query(`UPDATE ${item.name} SET deleted_at = $2, purge_after = $3 WHERE id = $1`, [item.id, LONG_AGO(), PAST()]);
      await client.query("COMMIT");
      const response = await restoring;
      expect(response.statusCode, response.body).toBe(404);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    expect((await rowOf(item)).deletedAt).not.toBeNull();
  });
});

/** The purge stopped inside its storage call, until `open`. */
function stoppedPurge() {
  let open!: () => void;
  let reached!: (media: PurgedMedia) => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const atStorage = new Promise<PurgedMedia>((resolve) => (reached = resolve));
  const repo = createRepository(handle.db).systemScope("a", "purge race");
  const done = purgeWorkspace(repo, async (media) => {
    reached(media);
    await gate;
  });
  return { atStorage, done, open };
}

async function expired(kind: string) {
  const item = await KINDS[kind]!();
  const table = item.table as typeof projects;
  await handle.db.update(table).set({ deletedAt: LONG_AGO(), purgeAfter: PAST() }).where(eq(table.id, item.id));
  return item;
}

describe("restore while the purge is at object storage", () => {
  const PURGED = Object.keys(KINDS).filter((kind) => kind !== "container");
  // What earlier tests left due goes first, so that the purge stops at this item's files.
  beforeEach(async () => {
    await purgeWorkspace(createRepository(handle.db).systemScope("a", "purge race"), async () => undefined);
  });

  it.each(PURGED)("holds no lock on a %s, and the restore is 404", async (kind) => {
    const item = await expired(kind);
    const purging = stoppedPurge();
    await purging.atStorage;
    // NOWAIT: a lock still held answers with an error instead of waiting.
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT id FROM ${item.held.name} WHERE id = $1 FOR UPDATE NOWAIT`, [item.held.id]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    const response = await item.restore();
    expect(response.statusCode, response.body).toBe(404);
    purging.open();
    expect(await purging.done).toEqual({ purged: 1, failed: 0 });
    expect(await rowOf(item)).toBeUndefined();
  });

});

/**
 * A restore asked for in time and a purge that runs when the thirty days are over,
 * both waiting for one row, in both orders. The days run out while they wait.
 */
describe("restore × purge as the thirty days run out", () => {
  it.each(["restore", "purge"])("%s first: the restore is 404 and the row goes", async (first) => {
    const item = await KINDS.video!();
    const taken: string[] = [];
    const client = await handle.pool.connect();
    let response: Awaited<ReturnType<Item["restore"]>>;
    let result: unknown;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [item.id]);
      const started: Promise<unknown>[] = [];
      const start = async (who: string) => {
        started.push(who === "restore" ? Promise.resolve(item.restore()).then((value) => (response = value)) : purge(taken).then((value) => (result = value)));
        await waitForLockWaits(handle.pool, started.length);
      };
      await start(first);
      await start(first === "restore" ? "purge" : "restore");
      await client.query("UPDATE deliverables SET deleted_at = $2, purge_after = $3 WHERE id = $1", [item.id, LONG_AGO(), PAST()]);
      await client.query("COMMIT");
      await Promise.all(started);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    expect(response!.statusCode, response!.body).toBe(404);
    expect(taken).toContain(`${item.id}-v`);
    expect(result).toMatchObject({ failed: 0 });
    expect(await rowOf(item)).toBeUndefined();
  });
});
