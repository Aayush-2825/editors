import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRepository,
  eq,
  payoutRequests,
  projects,
  StaleRowError,
  tasks,
  TenantScopeError,
  users,
  workflowStatuses,
  workspaces,
  type ScopedRepository,
  type VersionedTable,
} from "../src/index.js";
import { createTempDatabase } from "./temp-database.js";

let database: Awaited<ReturnType<typeof createTempDatabase>>;
let a: ScopedRepository;
let b: ScopedRepository;

beforeAll(async () => {
  database = await createTempDatabase("versioned");
  const { db } = database.handle;
  const repository = createRepository(db);
  a = repository.scoped({ workspaceId: "a" });
  b = repository.systemScope("b", "test fixtures");

  await db.insert(workspaces).values([
    { id: "a", name: "A", slug: "a" },
    { id: "b", name: "B", slug: "b" },
  ]);
  await db.insert(users).values({ id: "u1", name: "Priya", email: "priya@starship.test" });
  for (const [scope, ws] of [
    [a, "a"],
    [b, "b"],
  ] as const) {
    await scope.insert(projects).values({ id: `p-${ws}`, name: `Project ${ws}` });
    await scope.insert(workflowStatuses).values([
      { id: `todo-${ws}`, label: "To do", systemCategory: "backlog", position: 0 },
      { id: `doing-${ws}`, label: "Doing", systemCategory: "in_progress", position: 1 },
    ]);
    await scope.insert(tasks).values({
      id: `t-${ws}`,
      projectId: `p-${ws}`,
      statusId: `todo-${ws}`,
      title: `Task ${ws}`,
    });
  }
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

async function taskRow(id: string) {
  const [row] = await database.handle.db.select().from(tasks).where(eq(tasks.id, id));
  return row!;
}

describe("updateVersioned", () => {
  it("starts every stateful row at row_version 0 and event_seq 0", async () => {
    expect(await taskRow("t-a")).toMatchObject({ rowVersion: 0, eventSeq: 0 });
    const [ws] = await a.select().from(workspaces);
    expect(ws).toMatchObject({ rowVersion: 0, eventSeq: 0 });
  });

  it("applies the change, bumps row_version and event_seq, and returns the row", async () => {
    const before = await taskRow("t-a");
    const updated = await a.updateVersioned(tasks, {
      id: "t-a",
      expectedRowVersion: before.rowVersion,
      set: { statusId: "doing-a" },
    });
    expect(updated).toMatchObject({
      id: "t-a",
      statusId: "doing-a",
      rowVersion: before.rowVersion + 1,
      eventSeq: before.eventSeq + 1,
    });
    expect(await taskRow("t-a")).toEqual(updated);
  });

  it("throws StaleRowError with the current row on a stale version and changes nothing", async () => {
    const before = await taskRow("t-a");
    const attempt = a.updateVersioned(tasks, {
      id: "t-a",
      expectedRowVersion: before.rowVersion - 1,
      set: { statusId: "todo-a" },
    });
    await expect(attempt).rejects.toBeInstanceOf(StaleRowError);
    await attempt.catch((error: StaleRowError) => {
      expect(error).toMatchObject({
        table: "tasks",
        id: "t-a",
        expectedRowVersion: before.rowVersion - 1,
        current: before,
      });
    });
    expect(await taskRow("t-a")).toEqual(before);
  });

  it("lets exactly one of two concurrent updates with the same version win", async () => {
    const before = await taskRow("t-a");
    const results = await Promise.allSettled(
      ["todo-a", "doing-a"].map((statusId) =>
        a.transaction((tx) =>
          tx.updateVersioned(tasks, {
            id: "t-a",
            expectedRowVersion: before.rowVersion,
            set: { statusId },
          }),
        ),
      ),
    );
    const won = results.filter((result) => result.status === "fulfilled");
    const lost = results.filter((result) => result.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);

    const winner = (won[0] as PromiseFulfilledResult<typeof before>).value;
    const loser = (lost[0] as PromiseRejectedResult).reason as StaleRowError<typeof before>;
    expect(loser).toBeInstanceOf(StaleRowError);
    expect(loser.current).toEqual(winner);
    expect(await taskRow("t-a")).toMatchObject({
      statusId: winner.statusId,
      rowVersion: before.rowVersion + 1,
      eventSeq: before.eventSeq + 1,
    });
  });

  it("does not reach another workspace's row: current is null and the row is untouched", async () => {
    const before = await taskRow("t-b");
    const attempt = a.updateVersioned(tasks, {
      id: "t-b",
      expectedRowVersion: before.rowVersion,
      set: { title: "Taken" },
    });
    await expect(attempt).rejects.toMatchObject({ name: "StaleRowError", current: null });
    expect(await taskRow("t-b")).toEqual(before);
  });

  it("versions the workspace row itself, and only the scope's own", async () => {
    const [ws] = await a.select().from(workspaces);
    const updated = await a.updateVersioned(workspaces, {
      id: "a",
      expectedRowVersion: ws!.rowVersion,
      set: { status: "past_due" },
    });
    expect(updated).toMatchObject({ status: "past_due", rowVersion: ws!.rowVersion + 1 });

    await expect(
      a.updateVersioned(workspaces, { id: "b", expectedRowVersion: 0, set: { status: "read_only" } }),
    ).rejects.toMatchObject({ current: null });
    const [other] = await b.select().from(workspaces);
    expect(other).toMatchObject({ status: "active", rowVersion: 0 });
  });

  it("refuses managed columns in set, a bad version, and a table without row_version", async () => {
    for (const set of [{ rowVersion: 9 }, { eventSeq: 9 }, { id: "x" }, { workspaceId: "b" }]) {
      await expect(
        a.updateVersioned(tasks, { id: "t-a", expectedRowVersion: 0, set: set as never }),
      ).rejects.toBeInstanceOf(TenantScopeError);
    }
    for (const expectedRowVersion of [-1, 1.5]) {
      await expect(
        a.updateVersioned(tasks, { id: "t-a", expectedRowVersion, set: {} }),
      ).rejects.toBeInstanceOf(TypeError);
    }
    await expect(
      a.updateVersioned(projects as unknown as VersionedTable, {
        id: "p-a",
        expectedRowVersion: 0,
        set: {},
      }),
    ).rejects.toThrow(/has no rowVersion column/);
  });

  it("leaves the counters alone on a plain update (a position-only reorder)", async () => {
    const before = await taskRow("t-a");
    await a.update(tasks).set({ position: before.position + 1 }).where(eq(tasks.id, "t-a"));
    expect(await taskRow("t-a")).toMatchObject({
      position: before.position + 1,
      rowVersion: before.rowVersion,
      eventSeq: before.eventSeq,
    });
  });
});

describe("status CHECK constraints (migration 0009)", () => {
  it("accept the domain's states and reject anything else", async () => {
    await expect(
      b.update(workspaces).set({ status: "frozen" as never }).where(eq(workspaces.id, "b")),
    ).rejects.toThrow();
    await b.insert(payoutRequests).values({
      id: "pr-b",
      editorUserId: "u1",
      amountCents: 100,
      payoutMethod: "Wise",
      payoutDetails: "x",
      status: "cancelled",
    });
    await expect(
      b.update(payoutRequests).set({ status: "void" as never }).where(eq(payoutRequests.id, "pr-b")),
    ).rejects.toThrow();
    const [row] = await b.select().from(payoutRequests);
    expect(row).toMatchObject({ status: "cancelled", selfSettled: false, rowVersion: 0, eventSeq: 0 });
  });
});
