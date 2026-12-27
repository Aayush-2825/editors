import {
  and,
  asc,
  comments,
  createTestDatabase,
  eq,
  scriptComments,
  scripts,
  tasks,
  users,
  workflowStatuses,
  projects,
  workspaces,
  type DbClientHandle,
  type TestDatabase,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { convertScriptComments } from "./script-comments.js";

let database: TestDatabase;
let handle: DbClientHandle;
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute));

const old = (id: string, over: Partial<typeof scriptComments.$inferInsert> = {}) => ({
  id, workspaceId: "a", scriptId: "s-a", blockId: "b1", authorUserId: "u1", body: `Note ${id}`, createdAt: at(1), ...over,
});
const write = (...rows: ReturnType<typeof old>[]) => handle.db.insert(scriptComments).values(rows);
const now = () => handle.db.select().from(comments).orderBy(asc(comments.id));
const one = async (id: string) => (await now()).find((row) => row.id === id)!;

beforeAll(async () => {
  database = await createTestDatabase("convert_comments");
  handle = database.runtime;
  await handle.db.insert(users).values(["u1", "u2"].map((id) => ({ id, name: id, email: `${id}@x.test` })));
  for (const ws of ["a", "b"]) {
    await handle.db.insert(workspaces).values({ id: ws, name: ws, slug: `studio-${ws}` });
    await handle.db.insert(scripts).values({ id: `s-${ws}`, workspaceId: ws, title: `Script ${ws}` });
  }
  await handle.db.insert(scripts).values({ id: "s-gone", workspaceId: "a", title: "Deleted", deletedAt: at(9) });
}, 60_000);
afterAll(async () => {
  await database?.drop();
});
beforeEach(async () => {
  await handle.db.delete(comments);
  await handle.db.delete(scriptComments);
});

describe("old script comments become comments (SV5)", () => {
  it("each keeps its id, author, time, block, words and whether it is resolved, in its own workspace", async () => {
    await write(
      old("c1"),
      old("c2", { blockId: "b2", authorUserId: "u2", createdAt: at(2), resolvedAt: at(5), resolvedByUserId: "u1" }),
      old("c3", { workspaceId: "b", scriptId: "s-b", createdAt: at(3) }),
      old("c4", { scriptId: "s-gone", createdAt: at(4), body: "Two\nlines" }),
    );
    const before = await handle.db.select().from(scriptComments).orderBy(asc(scriptComments.id));
    expect(await convertScriptComments(handle.db)).toEqual({ scripts: 3, converted: 4, resolved: 0, failed: [] });

    const after = await now();
    const facts = (row: (typeof after)[number]) => ({
      id: row.id, workspaceId: row.workspaceId, scriptId: row.scriptId, blockId: row.scriptBlockId, authorUserId: row.authorUserId,
      body: row.plainText, resolvedAt: row.resolvedAt, createdAt: row.createdAt,
    });
    // Who resolved it has no place in `comments`; the old row keeps it.
    expect(after.map((row) => ({ ...facts(row), resolvedByUserId: row.id === "c2" ? "u1" : null }))).toEqual(before);
    for (const row of after) {
      expect(row).toMatchObject({ audience: "internal", scriptVersionId: null, versionId: null, taskId: null, parentId: null, frame: null, deletedAt: null });
      expect(row.body).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: row.plainText }] }] });
    }
    // The old table stays as it was, until someone says it may go.
    expect(await handle.db.select().from(scriptComments).orderBy(asc(scriptComments.id))).toEqual(before);
  });

  it("does nothing the second time, and takes what the old API still wrote in between", async () => {
    await write(old("c1"));
    await convertScriptComments(handle.db);
    const first = await now();
    expect(await convertScriptComments(handle.db)).toEqual({ scripts: 0, converted: 0, resolved: 0, failed: [] });
    expect(await now()).toEqual(first);

    await write(old("c2"));
    await handle.db.update(scriptComments).set({ resolvedAt: at(20) }).where(eq(scriptComments.id, "c1"));
    expect(await convertScriptComments(handle.db)).toEqual({ scripts: 1, converted: 1, resolved: 1, failed: [] });
    expect((await one("c1")).resolvedAt).toEqual(at(20));
    expect((await one("c2")).resolvedAt).toBeNull();
  });

  it("undoes nothing done since: reopened, deleted or reworded stays so", async () => {
    await write(old("open", { resolvedAt: at(5) }), old("gone"), old("words"));
    await convertScriptComments(handle.db);
    await handle.db.update(comments).set({ resolvedAt: null, updatedAt: at(30) }).where(eq(comments.id, "open"));
    await handle.db.update(comments).set({ deletedAt: at(30), updatedAt: at(30) }).where(eq(comments.id, "gone"));
    await handle.db.update(comments).set({ plainText: "Better", updatedAt: at(30) }).where(eq(comments.id, "words"));
    const before = await now();
    expect(await convertScriptComments(handle.db)).toEqual({ scripts: 0, converted: 0, resolved: 0, failed: [] });
    expect(await now()).toEqual(before);
  });

  it("keeps the time to the microsecond, as the database wrote it", async () => {
    await handle.db.insert(scriptComments).values(Array.from({ length: 5 }, (_, n) => ({ ...old(`t${n}`), createdAt: undefined })));
    await convertScriptComments(handle.db);
    const same = await handle.db.select({ id: comments.id }).from(comments).innerJoin(scriptComments, and(eq(scriptComments.id, comments.id), eq(scriptComments.createdAt, comments.createdAt)));
    expect(same).toHaveLength(5);
  });

  it("two workers at once make one of each", async () => {
    await write(...Array.from({ length: 30 }, (_, n) => old(`m${n}`)));
    const runs = await Promise.all([convertScriptComments(handle.db), convertScriptComments(handle.db)]);
    expect(runs.flatMap((run) => run.failed)).toEqual([]);
    expect(await now()).toHaveLength(30);
  });

  it("a script whose counts do not match is left as it was and named; the others go on", async () => {
    const alarm = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { db } = handle;
    await db.insert(projects).values({ id: "p", workspaceId: "a", name: "Film" });
    await db.insert(workflowStatuses).values({ id: "st", workspaceId: "a", label: "To do", color: "#000000", position: 0, systemCategory: "backlog" });
    await db.insert(tasks).values({ id: "t", workspaceId: "a", projectId: "p", statusId: "st", title: "Cut" });
    // The id is taken by a comment on something else.
    await db.insert(comments).values({ id: "taken", workspaceId: "a", taskId: "t", authorUserId: "u1", body: {}, plainText: "Mine", audience: "internal" });
    await write(old("taken"), old("fine"), old("other", { workspaceId: "b", scriptId: "s-b" }));
    expect(await convertScriptComments(db)).toEqual({ scripts: 1, converted: 1, resolved: 0, failed: ["s-a"] });
    expect((await now()).map((row) => row.id)).toEqual(["other", "taken"]);
    expect(await one("taken")).toMatchObject({ taskId: "t", scriptId: null, plainText: "Mine" });
    expect(alarm.mock.calls.flat().join(" ")).toMatch(/\[alert\].*s-a.*2.*1/);
    alarm.mockRestore();
  });
});
