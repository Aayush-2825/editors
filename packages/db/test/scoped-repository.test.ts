import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  auditLogs,
  channels,
  count,
  createRepository,
  eq,
  projects,
  tasks,
  TenantScopeError,
  users,
  workflowStatuses,
  workspaces,
  type Database,
  type ScopedRepository,
} from "../src/index.js";
import { createGlobalRepo } from "../src/repository/global.js";
import { createTempDatabase } from "./temp-database.js";

let database: Awaited<ReturnType<typeof createTempDatabase>>;
let a: ScopedRepository;
let b: ScopedRepository;

beforeAll(async () => {
  database = await createTempDatabase("scope");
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
    await scope.insert(projects).values({ id: `project-${ws}`, name: `Project ${ws}` });
    await scope
      .insert(workflowStatuses)
      .values({ id: `status-${ws}`, label: "Backlog", systemCategory: "backlog" });
    await scope.insert(tasks).values({
      id: `task-${ws}`,
      projectId: `project-${ws}`,
      statusId: `status-${ws}`,
      assigneeId: "u1",
      title: `Task ${ws}`,
    });
  }
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

const titleOf = async (id: string) =>
  (await database.handle.db.select().from(tasks).where(eq(tasks.id, id)))[0]?.title;

describe("scoped repository", () => {
  it("reads only the current workspace, with or without a caller predicate", async () => {
    expect((await a.select().from(projects)).map((p) => p.id)).toEqual(["project-a"]);
    expect(await a.select().from(projects).where(eq(projects.id, "project-b"))).toEqual([]);
    expect(await a.select({ n: count() }).from(tasks)).toEqual([{ n: 1 }]);
    expect(await a.selectDistinct({ id: tasks.id }).from(tasks).limit(5)).toEqual([
      { id: "task-a" },
    ]);
  });

  it("keeps the scope when where() is called again", async () => {
    const query = a.select().from(projects).$dynamic();
    query.where(eq(projects.id, "project-a"));
    query.where(eq(projects.id, "project-b"));
    expect(await query).toEqual([]);
  });

  it("scopes joined tenant tables and allows global ones", async () => {
    // A join condition that matches every row would leak without the injected predicate.
    const rows = await a
      .select({ task: tasks.id, project: projects.id, assignee: users.name })
      .from(tasks)
      .leftJoin(projects, eq(tasks.assigneeId, tasks.assigneeId))
      .innerJoin(users, eq(users.id, tasks.assigneeId));
    expect(rows).toEqual([{ task: "task-a", project: "project-a", assignee: "Priya" }]);
  });

  it("isolates A and B from each other: read, join, update and delete", async () => {
    for (const [scope, own, other] of [
      [a, "a", "b"],
      [b, "b", "a"],
    ] as const) {
      const theirs = eq(tasks.id, `task-${other}`);
      const joined = () =>
        scope
          .select({ task: tasks.id, project: projects.id })
          .from(tasks)
          .innerJoin(projects, eq(projects.id, tasks.projectId));

      expect(await scope.select().from(tasks).where(theirs)).toEqual([]);
      expect(await joined()).toEqual([{ task: `task-${own}`, project: `project-${own}` }]);
      expect(await joined().where(theirs)).toEqual([]);
      expect(await scope.update(tasks).set({ title: "taken" }).where(theirs).returning()).toEqual(
        [],
      );
      expect(await scope.delete(tasks).where(theirs).returning()).toEqual([]);
      expect(await titleOf(`task-${other}`)).toBeDefined();
      expect(await titleOf(`task-${other}`)).not.toBe("taken");
    }
  });

  it("refuses a mismatched workspaceId on insert from either side", () => {
    for (const [scope, other] of [
      [a, "b"],
      [b, "a"],
    ] as const) {
      const row = { id: "y", name: "Y", workspaceId: other };
      expect(() => scope.insert(projects).values(row)).toThrow(TenantScopeError);
      expect(() => scope.insert(projects).values([{ id: "z", name: "Z" }, row])).toThrow(
        TenantScopeError,
      );
    }
  });

  it("sees only its own workspace row", async () => {
    expect((await a.select().from(workspaces)).map((w) => w.id)).toEqual(["a"]);
  });

  it("sets workspace_id on insert and refuses a different one", async () => {
    expect(() =>
      a.insert(projects).values({ id: "x", name: "X", workspaceId: "b" }),
    ).toThrow(TenantScopeError);
    expect(() =>
      a.insert(auditLogs).values({ id: "x", action: "x", workspaceId: null }),
    ).toThrow(TenantScopeError);

    const [row] = await a.insert(auditLogs).values({ id: "log-1", action: "seen" }).returning();
    expect(row?.workspaceId).toBe("a");
  });

  it("cannot update or delete another workspace's rows", async () => {
    await a.update(tasks).set({ title: "taken" }).where(eq(tasks.id, "task-b"));
    await a.delete(tasks).where(eq(tasks.id, "task-b"));
    expect(await titleOf("task-b")).toBe("Task b");
    expect(() => a.update(tasks).set({ workspaceId: "b" })).toThrow(TenantScopeError);
  });

  it("filters an update with no predicate to the current workspace", async () => {
    await a.update(tasks).set({ title: "Renamed" });
    expect(await titleOf("task-a")).toBe("Renamed");
    expect(await titleOf("task-b")).toBe("Task b");
  });

  it("does not overwrite another workspace's row on conflict", async () => {
    await a
      .insert(projects)
      .values({ id: "project-b", name: "Hijack" })
      .onConflictDoUpdate({ target: projects.id, set: { name: "Hijack" } });
    expect((await b.select().from(projects))[0]?.name).toBe("Project b");
  });

  it("keeps the scope inside a transaction", async () => {
    const seen = await a.transaction((tx) => tx.select().from(projects));
    expect(seen.map((p) => p.id)).toEqual(["project-a"]);
  });

  it("refuses global tables, missing ids and unscopable queries", () => {
    const repository = createRepository(database.handle.db);
    expect(() => a.select().from(users)).toThrow(TenantScopeError);
    expect(() => a.delete(workspaces)).toThrow(TenantScopeError);
    expect(() => repository.scoped({ workspaceId: "" })).toThrow(TenantScopeError);
    expect(() => repository.systemScope("a", " ")).toThrow(TenantScopeError);
    expect(() => a.select().from(projects).rightJoin(tasks, eq(tasks.id, projects.id))).toThrow(
      TenantScopeError,
    );
  });
});

// A raw `x or true` must not bind looser than the injected workspace filter.
describe.each([
  ["a", "b"],
  ["b", "a"],
])("raw OR condition, scoped to %s (foreign: %s)", (own, other) => {
  const orTrue = () => sql`true or true`; // true on either side of the filter
  const ownRows = [{ task: `task-${own}`, project: `project-${own}` }];

  /** Runs `work` in a transaction that is always rolled back, so writes do not persist. */
  const rolledBack = async (work: (scope: ScopedRepository, raw: Database) => Promise<void>) => {
    const undo = new Error("rollback");
    await expect(
      database.handle.db.transaction(async (tx) => {
        const raw = tx as unknown as Database;
        await work(createRepository(raw).scoped({ workspaceId: own }), raw);
        throw undo;
      }),
    ).rejects.toBe(undo);
  };
  const foreignTask = (raw: Database) =>
    raw.select().from(tasks).where(eq(tasks.id, `task-${other}`));

  const scope = () => (own === "a" ? a : b);
  const fields = { task: tasks.id, project: projects.id };

  it("select returns no foreign rows", async () => {
    const rows = await scope().select().from(tasks).where(orTrue());
    expect(rows.map((t) => t.id)).toEqual([`task-${own}`]);
  });

  it("join returns no foreign rows, from the ON condition or the WHERE", async () => {
    const from = () => scope().select(fields).from(tasks);
    expect(await from().innerJoin(projects, orTrue())).toEqual(ownRows);
    expect(await from().leftJoin(projects, orTrue())).toEqual(ownRows);
    expect(
      await from().innerJoin(projects, eq(projects.id, tasks.projectId)).where(orTrue()),
    ).toEqual(ownRows);
  });

  it("update modifies no foreign rows", async () => {
    await rolledBack(async (tx, raw) => {
      const before = await foreignTask(raw);
      const changed = await tx.update(tasks).set({ title: "taken" }).where(orTrue()).returning();
      expect(changed.map((t) => t.id)).toEqual([`task-${own}`]);
      expect(await foreignTask(raw)).toEqual(before);
    });
  });

  it("delete removes no foreign rows", async () => {
    await rolledBack(async (tx, raw) => {
      const before = await foreignTask(raw);
      const removed = await tx.delete(tasks).where(orTrue()).returning();
      expect(removed.map((t) => t.id)).toEqual([`task-${own}`]);
      expect(await foreignTask(raw)).toEqual(before);
    });
  });

  it("upsert setWhere cannot reach a foreign row", async () => {
    await rolledBack(async (tx, raw) => {
      const changed = await tx
        .insert(projects)
        .values({ id: `project-${other}`, name: "Hijack" })
        .onConflictDoUpdate({ target: projects.id, set: { name: "Hijack" }, setWhere: orTrue() })
        .returning();
      expect(changed).toEqual([]);
      const [foreign] = await raw.select().from(projects).where(eq(projects.id, `project-${other}`));
      expect(foreign?.name).toBe(`Project ${other}`);
    });
  });
});

describe("global repository", () => {
  it("reaches non-tenant tables and refuses tenant tables", async () => {
    const global = createGlobalRepo(database.handle.db);
    expect(await global.select({ id: users.id }).from(users)).toEqual([{ id: "u1" }]);
    expect(() => global.select().from(channels)).toThrow(TenantScopeError);
    expect(() => global.select().from(users).innerJoin(tasks, eq(tasks.assigneeId, users.id))).toThrow(
      TenantScopeError,
    );
  });
});
