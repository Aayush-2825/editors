/**
 * Tree B, changes to folders (FOLDERS-V2-AND-HIERARCHY-PLAN §7.1, §10, §11): what
 * each does and refuses, who may, and its races in both orders.
 */
import { randomUUID } from "node:crypto";
import { eq, projectFiles, rawAssignments, rawFolders } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle, snapshot, stopHarness } from "../test/fixtures.js";
import {
  as,
  assign,
  giveRaw,
  giveTask,
  grant,
  makeProject,
  makeRawFile,
  makeRawFolder,
  startHierarchyHarness,
  userIds,
  type Who,
} from "../test/hierarchy-harness.js";
import { bothOrders, expectSoundRaw, fileRow, folderRow, lastAudit, outcome } from "../test/raw-tree.js";

beforeAll(startHierarchyHarness, 60_000);
afterAll(stopHarness);

let projectId: string;
beforeEach(async () => {
  projectId = await makeProject({ clientId: null });
});

const folder = (parent?: { id: string; depth: number }, name?: string) => makeRawFolder({ projectId, parent, name });
/** A chain of `n` folders, from the top. */
async function chain(n: number) {
  const made: Awaited<ReturnType<typeof folder>>[] = [];
  for (let i = 0; i < n; i++) made.push(await folder(made.at(-1)));
  return made;
}
const at = (rest = "") => `/projects/${projectId}/raw/folders${rest}`;
const create = (body: object, who: Who = "pm") => as(who, "POST", at(), body);
const rename = (id: string, name: string, expectedRowVersion = 0, who: Who = "pm") => as(who, "PATCH", at(`/${id}`), { name, expectedRowVersion });
const move = (id: string, parentId: string | null, expectedRowVersion = 0, who: Who = "pm") =>
  as(who, "POST", at(`/${id}/move`), { parentId, expectedRowVersion });
const remove = (id: string, expectedRowVersion = 0, who: Who = "pm") =>
  as(who, "DELETE", at(`/${id}?expectedRowVersion=${expectedRowVersion}`));

describe("create", () => {
  it("makes a folder at the raw root and in another", async () => {
    const top = await create({ name: "  Day 1 " });
    expect(top.statusCode, top.body).toBe(201);
    const made = top.json().folder;
    expect(top.json()).toEqual({ folder: { id: made.id, parentId: null, name: "Day 1", rowVersion: 0 } });
    const inner = (await create({ parentId: made.id, name: "Drone" })).json().folder;
    expect(await folderRow(inner.id)).toMatchObject({ projectId, parentId: made.id, depth: 2, workspaceId: "a", createdById: userIds.pm });
    expect(await lastAudit(inner.id)).toMatchObject({
      action: "raw_folder.created",
      targetType: "raw_folder",
      metadata: { name: "Drone", projectId, parentId: made.id },
    });
  });

  it("answers a repeated key with the first answer, and needs a key", async () => {
    const headers = { "idempotency-key": randomUUID() };
    const send = (with_: Record<string, string>) => as("pm", "POST", at(), { name: "Once" }, with_);
    const [first, again] = [await send(headers), await send(headers)];
    expect([again.statusCode, again.json()]).toEqual([201, first.json()]);
    expect(outcome(await send({}))).toBe("400 IDEMPOTENCY_KEY_REQUIRED");
  });

  it("refuses a ninth level, a taken name, and a place that is not there", async () => {
    const levels = await chain(8);
    expect(outcome(await create({ parentId: levels[7]!.id, name: "Nine" }))).toBe("422 RAW_FOLDER_DEPTH_LIMIT");
    await folder(undefined, "Day 1");
    expect(outcome(await create({ name: "DAY 1" }))).toBe("409 RAW_FOLDER_NAME_TAKEN");
    expect(outcome(await create({ parentId: levels[0]!.id, name: "Day 1" }))).toBe(201);
    expect((await create({ parentId: randomUUID(), name: "X" })).statusCode).toBe(404);
    const other = await makeRawFolder({ projectId: await makeProject({ clientId: null }) });
    expect((await create({ parentId: other.id, name: "X" })).statusCode).toBe(404);
    for (const body of [{}, { name: " " }, { name: "x".repeat(121) }, { name: "a\0b" }]) expect((await create(body)).statusCode).toBe(400);
  });

  it("stops at 500 in one folder and 2,000 in the project", async () => {
    const tops = [await folder(), await folder(), await folder(), await folder(), await folder()];
    const fill = (parentId: string, n: number) =>
      handle.pool.query(
        `insert into raw_folders (id, workspace_id, project_id, parent_id, depth, name)
         select gen_random_uuid()::text, 'a', $1, $2, 2, 'n' || n from generate_series(1, $3::int) n`,
        [projectId, parentId, n],
      );
    await fill(tops[0]!.id, 499);
    expect(outcome(await create({ parentId: tops[0]!.id, name: "500th" }))).toBe(201);
    expect(outcome(await create({ parentId: tops[0]!.id, name: "501st" }))).toBe("409 RAW_FOLDER_LIMIT");
    expect(outcome(await move(tops[4]!.id, tops[0]!.id))).toBe("409 RAW_FOLDER_LIMIT");
    for (const top of tops.slice(1, 3)) await fill(top.id, 500);
    await fill(tops[3]!.id, 494); // 5 + 500 + 500 + 500 + 494 = 1,999
    expect(outcome(await create({ name: "2,000th" }))).toBe(201);
    expect(outcome(await create({ name: "2,001st" }))).toBe("409 RAW_FOLDER_LIMIT");
    // A full project can still be rearranged.
    expect(outcome(await move(tops[4]!.id, tops[3]!.id))).toBe(200);
  });
});

describe("rename and move", () => {
  it("renames the copy the caller saw", async () => {
    const { id } = await folder(undefined, "Old");
    await folder(undefined, "Taken");
    expect((await rename(id, "New")).json()).toEqual({ folder: { id, parentId: null, name: "New", rowVersion: 1 } });
    expect(await lastAudit(id)).toMatchObject({ action: "raw_folder.renamed", metadata: { from: "Old", to: "New" } });
    const stale = await rename(id, "Newer");
    expect([outcome(stale), stale.json()]).toMatchObject(["409 STALE_RESOURCE", { current: { id, name: "New", rowVersion: 1 } }]);
    expect(outcome(await rename(id, "TAKEN", 1))).toBe("409 RAW_FOLDER_NAME_TAKEN");
    expect(outcome(await rename(id, "NEW", 1))).toBe(200);
  });

  it("carries everything below, and versions only the folder moved", async () => {
    const [top, middle, leaf] = await chain(3);
    const other = await folder();
    const file = await makeRawFile({ projectId, folderId: leaf!.id });
    expect((await move(middle!.id, other.id)).json()).toMatchObject({ folder: { parentId: other.id, rowVersion: 1 } });
    expect((await move(middle!.id, null, 1)).json()).toMatchObject({ folder: { parentId: null, rowVersion: 2 } });
    expect([(await folderRow(middle!.id)).depth, (await folderRow(leaf!.id)).depth, (await folderRow(leaf!.id)).rowVersion]).toEqual([1, 2, 0]);
    expect((await fileRow(file)).rawFolderId).toBe(leaf!.id);
    expect(await lastAudit(middle!.id)).toMatchObject({ action: "raw_folder.moved", metadata: { from: other.id, to: null } });
    expect(outcome(await move(top!.id, leaf!.id))).toBe(200);
    expect((await move(top!.id, leaf!.id, 1)).json()).toMatchObject({ folder: { rowVersion: 1 } });
    await expectSoundRaw(projectId);
  });

  it("refuses itself, what is below it, a ninth level, a taken name, another project and an old copy", async () => {
    const [top, middle, leaf] = await chain(3);
    for (const target of [top!, middle!, leaf!]) expect(outcome(await move(top!.id, target.id))).toBe("422 RAW_MOVE_INVALID");
    const deep = await chain(7);
    expect(outcome(await move(middle!.id, deep[6]!.id))).toBe("422 RAW_FOLDER_DEPTH_LIMIT");
    await folder(top, "Same");
    expect(outcome(await move((await folder(undefined, "SAME")).id, top!.id))).toBe("409 RAW_FOLDER_NAME_TAKEN");
    expect(outcome(await move(middle!.id, null, 4))).toBe("409 STALE_RESOURCE");
    const other = await makeRawFolder({ projectId: await makeProject({ clientId: null }) });
    for (const target of [randomUUID(), other.id]) expect((await move(middle!.id, target)).statusCode).toBe(404);
    // Nor is a folder reached through a project it is not in.
    for (const response of [await rename(other.id, "X"), await move(other.id, null), await remove(other.id)]) expect(response.statusCode).toBe(404);
    await expectSoundRaw(projectId);
  });
});

describe("delete", () => {
  it("takes everything below in one deletion, detached and remembered", async () => {
    const [top, middle, leaf] = await chain(3);
    const beside = await folder(top);
    const [inMiddle, inLeaf, stays] = [
      await makeRawFile({ projectId, folderId: middle!.id }),
      await makeRawFile({ projectId, folderId: leaf!.id }),
      await makeRawFile({ projectId, folderId: top!.id }),
    ];
    await giveRaw("editor", projectId, { folder: leaf!.id });
    expect(outcome(await remove(middle!.id, 3))).toBe("409 STALE_RESOURCE");
    const before = Date.now();
    expect((await remove(middle!.id)).json()).toEqual({ deleted: true, folderId: middle!.id, counts: { folders: 1, files: 2 } });

    const [m, l] = [await folderRow(middle!.id), await folderRow(leaf!.id)];
    expect(m).toMatchObject({ parentId: null, depth: 1, deletedFromId: top!.id, deletedById: userIds.pm, rowVersion: 1 });
    expect(l).toMatchObject({ parentId: middle!.id, depth: 2, deletedFromId: null, rowVersion: 1 });
    expect(m.deletionId).toBeTruthy();
    expect(Math.round((m.purgeAfter!.getTime() - before) / 86_400_000)).toBe(30);
    for (const row of [l, await fileRow(inMiddle), await fileRow(inLeaf)]) {
      expect(row).toMatchObject({ deletionId: m.deletionId, deletedAt: m.deletedAt, purgeAfter: m.purgeAfter, deletedById: userIds.pm, rowVersion: 1 });
    }
    expect((await fileRow(inLeaf)).rawFolderId).toBe(leaf!.id);
    for (const row of [await folderRow(top!.id), await folderRow(beside.id), await fileRow(stays)]) expect(row.deletedAt).toBeNull();
    // The assignments stay, for a restore.
    expect(await handle.db.select().from(rawAssignments).where(eq(rawAssignments.rawFolderId, leaf!.id))).toHaveLength(1);
    expect(await lastAudit(middle!.id)).toMatchObject({
      action: "raw_folder.deleted",
      metadata: { name: m.name, projectId, parentId: top!.id, deletionId: m.deletionId, folders: 1, files: 2 },
    });

    // Gone for every command and read, and its name is free.
    expect((await remove(middle!.id, 1)).statusCode).toBe(404);
    expect((await rename(leaf!.id, "Back", 1)).statusCode).toBe(404);
    expect((await as("pm", "GET", `/projects/${projectId}/raw?folderId=${middle!.id}`)).statusCode).toBe(404);
    expect((await as("pm", "GET", `/projects/${projectId}/files`)).json().files.map((row: { id: string }) => row.id)).toEqual([stays]);
    expect(outcome(await create({ parentId: top!.id, name: m.name }))).toBe(201);
    await expectSoundRaw(projectId);
  });

  it("leaves what was deleted before in its own deletion", async () => {
    const [top, middle] = await chain(2);
    expect(outcome(await remove(middle!.id))).toBe(200);
    const first = (await folderRow(middle!.id)).deletionId;
    expect((await remove(top!.id)).json()).toMatchObject({ counts: { folders: 0, files: 0 } });
    expect((await folderRow(middle!.id)).deletionId).toBe(first);
    expect((await folderRow(top!.id)).deletionId).not.toBe(first);
  });
});

describe("who may change folders", () => {
  it("managers all; people of the project what they made; the others nothing", async () => {
    projectId = await makeProject({ clientId: "client-a" });
    for (const who of ["editor", "writer"] as const) await assign(who, projectId);
    await giveTask("tasked", projectId);
    await grant(projectId);
    const given = await folder();
    await giveRaw("tasked", projectId, { folder: given.id });
    const hidden = await folder();
    const target = await folder();
    const before = await snapshot("a");

    const others = (who: Who, id: string) => [rename(id, "Mine", 0, who), move(id, target.id, 0, who), remove(id, 0, who)];
    const codes = async (work: PromiseLike<{ statusCode: number }>[]) => (await Promise.all(work)).map((response) => response.statusCode);
    for (const who of ["editor", "writer"] as const) expect(await codes(others(who, given.id)), who).toEqual([403, 403, 403]);
    expect((await create({ name: "Mine" }, "tasked")).statusCode).toBe(403);
    expect((await create({ name: "Mine", parentId: given.id }, "tasked")).statusCode).toBe(403);
    expect((await create({ name: "Mine", parentId: hidden.id }, "tasked")).statusCode).toBe(404);
    expect(await codes(others("tasked", given.id))).toEqual([403, 403, 403]);
    expect(await codes(others("tasked", hidden.id))).toEqual([404, 404, 404]);
    expect((await create({ name: "Mine" }, "client")).statusCode).toBe(403);
    expect((await create({ name: "Mine", parentId: given.id }, "client")).statusCode).toBe(404);
    expect(await codes(others("client", given.id))).toEqual([404, 404, 404]);
    expect(await snapshot("a")).toEqual(before);

    const own = (await create({ name: "Editor's" }, "editor")).json().folder;
    expect(outcome(await rename(own.id, "Still theirs", 0, "editor"))).toBe(200);
    expect(outcome(await move(own.id, given.id, 1, "editor"))).toBe(200);
    expect((await remove(own.id, 2, "editor")).statusCode).toBe(403);
    expect(outcome(await remove(own.id, 2, "owner"))).toBe(200);
  });
});

describe("races (§10)", () => {
  /** New rows for each order, in a project of their own. */
  const fresh = async <T extends object>(make: () => Promise<T>) => {
    projectId = await makeProject({ clientId: null });
    return { projectId, ...(await make()) };
  };

  it("move × move, into each other: never a loop", async () => {
    const [first, second] = await bothOrders(
      () => fresh(async () => ({ x: await folder(), y: await folder() })),
      ({ x, y }) => move(x.id, y.id),
      ({ x, y }) => move(y.id, x.id),
    );
    expect([first.a, first.b]).toEqual([200, "422 RAW_MOVE_INVALID"]);
    expect([second.a, second.b]).toEqual(["422 RAW_MOVE_INVALID", 200]);
  });

  it("two moves that together pass the depth limit", async () => {
    const [first, second] = await bothOrders(
      () => fresh(async () => ({ seven: (await chain(7))[0]!, one: await folder(), into: await folder() })),
      ({ seven, one }) => move(seven.id, one.id),
      ({ one, into }) => move(one.id, into.id),
    );
    expect([first.a, first.b]).toEqual([200, "422 RAW_FOLDER_DEPTH_LIMIT"]);
    expect([second.a, second.b]).toEqual(["422 RAW_FOLDER_DEPTH_LIMIT", 200]);
  });

  it("move × delete of the target: deleted with it, or never there", async () => {
    const [first, second] = await bothOrders(
      () => fresh(async () => ({ it: await folder(), target: await folder() })),
      ({ it, target }) => move(it.id, target.id),
      ({ target }) => remove(target.id),
    );
    expect([first.a, first.b]).toEqual([200, 200]);
    expect((await folderRow(first.fixture.it.id)).deletionId).toBe((await folderRow(first.fixture.target.id)).deletionId);
    expect([second.a, second.b]).toEqual(["404 NOT_FOUND", 200]);
    expect((await folderRow(second.fixture.it.id)).deletedAt).toBeNull();
  });

  it("create × delete of the parent: deleted with it, or never made", async () => {
    const [first, second] = await bothOrders(
      () => fresh(async () => ({ parent: await folder() })),
      ({ parent }) => create({ parentId: parent.id, name: "Child" }),
      ({ parent }) => remove(parent.id),
    );
    expect([first.a, first.b]).toEqual([201, 200]);
    expect([second.a, second.b]).toEqual(["404 NOT_FOUND", 200]);
    const below = (id: string) => handle.db.select().from(rawFolders).where(eq(rawFolders.parentId, id));
    expect([(await below(first.fixture.parent.id))[0]!.deletedAt, await below(second.fixture.parent.id)]).toEqual([expect.any(Date), []]);
  });

  it("create × create with one name", async () => {
    const [first, second] = await bothOrders(
      () => fresh(async () => ({})),
      () => create({ name: "Twice" }),
      () => create({ name: "twice" }),
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([201, "409 RAW_FOLDER_NAME_TAKEN", "409 RAW_FOLDER_NAME_TAKEN", 201]);
  });

  it("the project lock lets ordinary inserts under the project through", async () => {
    const other = await handle.pool.connect();
    try {
      await other.query("BEGIN");
      await other.query("SELECT 1 FROM projects WHERE id = $1 FOR KEY SHARE", [projectId]);
      expect(outcome(await create({ name: "Meanwhile" }))).toBe(201);
    } finally {
      await other.query("ROLLBACK");
      other.release();
    }
    expect(await handle.db.select().from(projectFiles).where(eq(projectFiles.projectId, projectId))).toEqual([]);
  });
});
