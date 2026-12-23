/**
 * B2b-1: cursor pagination of projects, deliverables, tasks and access
 * requests. Visibility is part of the page query, so every list is checked
 * against an oracle: all rows, filtered one at a time by `authorize`.
 */
import { authorize, loadActor, loadPolicyContext, type PolicyRefs, type ResourceRef } from "@repo/authz";
import { createRepository } from "@repo/db";
import {
  clientProjectAccess,
  deliverables,
  eq,
  projectAccessRequests,
  projects,
  tasks,
  versions,
  workspaceMembers,
} from "@repo/db/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, app, handle, inviteUser, PASSWORD, startHarness, stopHarness } from "../test/fixtures.js";

type Who = "pm" | "editor" | "client" | "guest";
type ListRow = { id: string } & Record<string, unknown>;

const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
const cookies = {} as Record<Who, string>;
const userIds = {} as Record<Exclude<Who, "guest">, string>;
const pad = (n: number) => String(n).padStart(2, "0");
/** The project that holds the deliverables; the client and the editor's task are in it. */
const P = "p00";
const SECRET_FOLDER = "Quokka internal cuts";

async function signIn(email: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: HEADERS,
    payload: { email, password: PASSWORD },
  });
  return [response.headers["set-cookie"] ?? []].flat().map((entry) => entry.split(";")[0]).join("; ");
}

const get = (who: Who, path: string) =>
  app.inject({
    method: "GET",
    url: `/api/v1/workspace${path}`,
    headers: { ...HEADERS, cookie: cookies[who] },
  });

const withQuery = (path: string, query: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, String(value));
  return `${path}${path.includes("?") ? "&" : "?"}${search.toString()}`;
};

/** Every page of a list. Each page but the last must be full, and none empty. */
async function walk(who: Who, path: string, key: string, limit: number) {
  const rows: ListRow[] = [];
  const bodies: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 500; page += 1) {
    const response = await get(who, withQuery(path, { limit, cursor }));
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as Record<string, unknown> & { nextCursor: string | null };
    const items = body[key] as ListRow[];
    bodies.push(response.body);
    rows.push(...items);
    if (body.nextCursor === null) {
      if (page > 0) expect(items.length).toBeGreaterThan(0);
      return { rows, bodies, ids: rows.map((row) => row.id) };
    }
    expect(items.length).toBe(limit);
    cursor = body.nextCursor;
  }
  throw new Error("the list never ended");
}

const REF_KEY = { project: "projectIds", task: "taskIds", deliverable: "deliverableIds" } as const;

/** `sql` lists every candidate id in list order; `authorize` decides each. */
async function oracle(who: Exclude<Who, "guest">, kind: keyof typeof REF_KEY, sql: string): Promise<string[]> {
  const repo = createRepository(handle.db).scoped({ workspaceId: "a" });
  const actor = await loadActor(repo, { userId: userIds[who] } as Parameters<typeof loadActor>[1]);
  const ids = (await handle.pool.query<{ id: string }>(sql)).rows.map((row) => row.id);
  const policy = await loadPolicyContext(repo, actor!, { [REF_KEY[kind]]: ids } as PolicyRefs);
  return ids.filter((id) => authorize(policy, { kind, id } as ResourceRef, "view").allow);
}

const PROJECTS_SQL = "select id from projects where workspace_id = 'a' order by updated_at desc, id desc";
const TASKS_SQL = "select id from tasks where workspace_id = 'a' order by updated_at desc, id desc";
const deliverablesSql = (where = "true") =>
  `select id from deliverables where workspace_id = 'a' and project_id = '${P}' and deleted_at is null and ${where} order by updated_at desc, id desc`;
const REQUESTS_SQL =
  "select id from project_access_requests where workspace_id = 'a' and status = 'pending' order by created_at, id";

/**
 * Rows within microseconds of each other, several sharing one value: a cursor
 * cut to milliseconds, or one without the id, skips or repeats rows here.
 */
async function crowd(table: string, column: "updated_at" | "created_at") {
  await handle.pool.query(`
    update ${table} as t set ${column} = timestamptz '2026-05-01 10:00:00+00' + (r.n % 7) * interval '1 microsecond'
    from (select id, row_number() over (order by id) as n from ${table}) as r where r.id = t.id`);
}

/** Queries sent by any client of the test pool. */
let queries = 0;
/** Their SQL text, for checking what a query is scoped to. */
const statements: string[] = [];
let restoreCounter = () => {};
function installCounter() {
  const proto = (handle.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client
    .prototype;
  const original = proto.query;
  proto.query = function (this: unknown, ...args: unknown[]) {
    queries += 1;
    const [first] = args as [string | { text?: string }];
    statements.push(typeof first === "string" ? first : (first.text ?? ""));
    return original.apply(this, args);
  };
  restoreCounter = () => {
    proto.query = original;
  };
}

beforeAll(async () => {
  await startHarness();
  const { db } = handle;
  for (const [who, role] of [
    ["pm", "project_manager"],
    ["editor", "editor"],
    ["client", "client_reviewer"],
  ] as const) {
    const email = `${who}@starship.test`;
    userIds[who] = (await inviteUser({ email, name: who, headers: HEADERS })).userId;
    await db.insert(workspaceMembers).values({
      id: `m-${who}`,
      workspaceId: "a",
      userId: userIds[who],
      role,
      clientId: who === "client" ? "client-a" : null,
    });
    cookies[who] = await signIn(email);
  }
  cookies.guest = "";

  const [seeded] = await db.select({ statusId: tasks.statusId }).from(tasks).where(eq(tasks.id, "task-a"));
  const statusId = seeded!.statusId;
  // 60 projects. The editor holds a task in every fifth and belongs to none.
  const numbers = Array.from({ length: 60 }, (_, n) => n);
  await db.insert(projects).values(
    numbers.map((n) => ({ id: `p${pad(n)}`, workspaceId: "a", name: `Project ${pad(n)}`, clientId: n === 0 ? "client-a" : null })),
  );
  await db.insert(tasks).values(
    numbers.flatMap((n) => [
      { id: `t${pad(n)}-mine`, workspaceId: "a", projectId: `p${pad(n)}`, statusId, title: `Mine ${pad(n)}`, assigneeId: n % 5 === 0 ? userIds.editor : userIds.pm },
      { id: `t${pad(n)}-other`, workspaceId: "a", projectId: `p${pad(n)}`, statusId, title: `Other ${pad(n)}` },
    ]),
  );
  await db.insert(clientProjectAccess).values({
    id: randomUUID(),
    workspaceId: "a",
    clientId: "client-a",
    memberId: "m-client",
    projectId: P,
  });

  // 60 deliverables of one project, most hidden from the editor and the client.
  await db.insert(deliverables).values(
    numbers.map((n) => ({
      id: `d${pad(n)}`,
      workspaceId: "a",
      projectId: P,
      name: `Cut ${pad(n)}`,
      taskId: n % 4 === 0 ? "t00-mine" : null,
      folderName: n % 5 === 0 ? null : n % 2 === 0 ? "Selects" : "Finals",
      isArchived: n % 7 === 3,
      deletedAt: n % 11 === 7 ? new Date() : null, purgeAfter: n % 11 === 7 ? new Date() : null,
    })),
  );
  // n % 3: 0 the client sees it, 1 internal only, 2 visible once but trashed or deleted.
  await db.insert(versions).values(
    numbers.map((n) => ({
      id: randomUUID(),
      workspaceId: "a",
      deliverableId: `d${pad(n)}`,
      versionNumber: 1,
      uploadedBy: userIds.pm,
      originalKey: `secret-key-${pad(n)}`,
      sizeBytes: 1,
      isClientVisible: n % 3 !== 1,
      processingStatus: n % 3 === 2 && n % 2 === 0 ? ("trashed" as const) : ("ready" as const),
      deletedAt: n % 3 === 2 && n % 2 === 1 ? new Date() : null, purgeAfter: n % 3 === 2 && n % 2 === 1 ? new Date() : null,
    })),
  );

  // A folder holding only internal work, live and archived: a client must never learn its name.
  await db.insert(deliverables).values(
    [false, true].map((isArchived, n) => ({
      id: `d-secret-${n}`,
      workspaceId: "a",
      projectId: P,
      name: `Secret ${n}`,
      folderName: SECRET_FOLDER,
      isArchived,
    })),
  );
  await db.insert(versions).values(
    [0, 1].map((n) => ({
      id: randomUUID(),
      workspaceId: "a",
      deliverableId: `d-secret-${n}`,
      versionNumber: 1,
      uploadedBy: userIds.pm,
      originalKey: "secret-key-folder",
      sizeBytes: 1,
      isClientVisible: false,
      processingStatus: "ready" as const,
    })),
  );

  await db.insert(projectAccessRequests).values(
    numbers.slice(0, 40).map((n) => ({
      id: randomUUID(),
      workspaceId: "a",
      projectId: `p${pad(n)}`,
      userId: userIds.editor,
      status: n % 8 === 0 ? ("declined" as const) : ("pending" as const),
    })),
  );

  await crowd("projects", "updated_at");
  await crowd("tasks", "updated_at");
  await crowd("deliverables", "updated_at");
  await crowd("project_access_requests", "created_at");
  // The first deliverable listed has a version and a task, so one row costs what many do.
  await handle.pool.query("update deliverables set updated_at = timestamptz '2026-05-02 10:00:00+00' where id = 'd00'");
  installCounter();
  await analyzeTestDatabase();
}, 120_000);
afterAll(async () => {
  restoreCounter();
  await stopHarness();
});

const videos = `/projects/${P}/videos`;

describe("the union of all pages equals the authorize-filtered list", () => {
  it.each(["pm", "editor"] as const)("projects, %s", async (who) => {
    const expected = await oracle(who, "project", PROJECTS_SQL);
    expect(expected.length).toBeGreaterThan(10);
    for (const limit of [1, 5]) expect((await walk(who, "/projects", "projects", limit)).ids).toEqual(expected);
  }, 60_000);

  it.each(["pm", "editor"] as const)("tasks, %s", async (who) => {
    const expected = await oracle(who, "task", TASKS_SQL);
    expect(expected.length).toBeGreaterThan(10);
    for (const limit of [1, 5]) expect((await walk(who, "/tasks", "tasks", limit)).ids).toEqual(expected);
  }, 60_000);

  it.each(["pm", "editor", "client"] as const)("deliverables, %s", async (who) => {
    const expected = await oracle(who, "deliverable", deliverablesSql());
    expect(expected.length).toBeGreaterThan(5);
    for (const limit of [1, 4]) {
      const { ids, bodies } = await walk(who, videos, "assets", limit);
      expect(ids).toEqual(expected);
      if (who === "client") expect(bodies.join("")).not.toContain("secret-key");
    }
    if (who !== "pm") {
      const all = await oracle("pm", "deliverable", deliverablesSql());
      expect(expected.length).toBeLessThan(all.length / 2);
    }
  }, 60_000);

  it("access requests, pm", async () => {
    const expected = (await handle.pool.query<{ id: string }>(REQUESTS_SQL)).rows.map((row) => row.id);
    expect(expected.length).toBeGreaterThan(30);
    for (const limit of [1, 7]) {
      expect((await walk("pm", "/access-requests", "requests", limit)).ids).toEqual(expected);
    }
  }, 60_000);

  it.each([
    ["editor", "/access-requests", 403],
    ["client", "/access-requests", 403],
    ["client", "/projects", 403],
    ["client", "/tasks", 403],
    ["guest", "/projects", 401],
    ["guest", "/tasks", 401],
    ["guest", videos, 401],
    ["guest", "/access-requests", 401],
  ] as const)("%s is refused %s", async (who, path, status) => {
    expect((await get(who, path)).statusCode).toBe(status);
  });
});

describe("deliverables: folders and the archived filter", () => {
  it.each(["pm", "editor", "client"] as const)("filters and counts only what %s may see", async (who) => {
    const filters = [
      [{ folderName: "Selects" }, "folder_name = 'Selects'"],
      [{ unfiled: "true" }, "folder_name is null"],
      [{ archived: "true" }, "is_archived"],
      [{ archived: "false", folderName: "Finals" }, "not is_archived and folder_name = 'Finals'"],
    ] as const;
    for (const [query, where] of filters) {
      const expected = await oracle(who, "deliverable", deliverablesSql(where));
      expect((await walk(who, withQuery(videos, query), "assets", 2)).ids).toEqual(expected);
    }

    const count = async (where: string) => (await oracle(who, "deliverable", deliverablesSql(where))).length;
    const folders = [];
    for (const folderName of ["Finals", SECRET_FOLDER, "Selects"]) {
      // A folder with nothing the caller may see is not named.
      const found = await count(`not is_archived and folder_name = '${folderName}'`);
      if (found > 0) folders.push({ folderName, count: found });
    }
    const expected = {
      all: await count("not is_archived"),
      unfiled: await count("not is_archived and folder_name is null"),
      archived: await count("is_archived"),
      folders,
    };
    for (const query of [{ folderName: "Selects" }, { archived: "true" }, { archived: "false" }]) {
      const response = await get(who, withQuery(videos, { limit: 1, ...query }));
      expect(response.json().folderCounts).toEqual(expected);
      if (who === "client") expect(response.body).not.toContain(SECRET_FOLDER);
    }
  });
});

const LISTS = [
  ["/projects", "projects"],
  ["/tasks", "tasks"],
  [videos, "assets"],
  ["/access-requests", "requests"],
] as const;

describe("parameters", () => {
  it.each(LISTS)("%s: a bad cursor is 400 INVALID_CURSOR", async (path) => {
    const forged = Buffer.from(JSON.stringify({ k: "2026-02-30T00:00:00.000000Z", id: "x" })).toString("base64url");
    for (const cursor of ["nonsense", "2026-01-01T00:00:00.000Z|p00", forged, ""]) {
      const response = await get("pm", withQuery(path, { cursor }));
      expect([cursor, response.statusCode, response.json().code]).toEqual([cursor, 400, "INVALID_CURSOR"]);
    }
  });

  it.each(LISTS)("%s: limit is 1 to 100", async (path) => {
    for (const limit of [0, 101]) {
      const response = await get("pm", withQuery(path, { limit }));
      expect([response.statusCode, response.json().code]).toEqual([400, "VALIDATION_ERROR"]);
    }
    expect((await get("pm", withQuery(path, { limit: 100 }))).statusCode).toBe(200);
  });

  it("answers 50 rows when no limit is given", async () => {
    const body = (await get("pm", "/projects")).json();
    expect(body.projects).toHaveLength(50);
    expect(body.nextCursor).toEqual(expect.any(String));
  });

  it("a row created between two pages does not repeat or hide any other", async () => {
    const before = await oracle("pm", "project", PROJECTS_SQL);
    const first = (await get("pm", "/projects?limit=10")).json();
    await handle.db.insert(projects).values({ id: "p-new", workspaceId: "a", name: "New" });
    const rest = await walk("pm", "/projects", "projects", 100);
    const second = (await get("pm", withQuery("/projects", { limit: 100, cursor: first.nextCursor }))).json();
    expect([...first.projects, ...second.projects].map((row: ListRow) => row.id)).toEqual(before);
    expect(rest.ids).toContain("p-new");
    await handle.db.delete(projects).where(eq(projects.id, "p-new"));
  });
});

const nextCursor = async (path: string) => {
  const response = await get("pm", withQuery(path, { limit: 1 }));
  const { nextCursor: cursor } = response.json() as { nextCursor: string };
  expect(cursor, response.body).toEqual(expect.any(String));
  return cursor;
};

const refused = async (path: string, cursor: string) => {
  const response = await get("pm", withQuery(path, { cursor }));
  return [path, response.statusCode, response.json().code];
};

describe("a cursor belongs to the list and filters that gave it", () => {
  it.each(["/tasks", videos, "/access-requests"])("a projects cursor is refused by %s", async (path) => {
    expect(await refused(path, await nextCursor("/projects"))).toEqual([path, 400, "INVALID_CURSOR"]);
  });

  it.each([
    [`${videos}?archived=false`, [`${videos}?archived=true`, videos, `${videos}?archived=false&folderName=Selects`]],
    [`${videos}?folderName=Selects`, [`${videos}?folderName=Finals`, `${videos}?unfiled=true`, videos]],
    [videos, ["/projects/p05/videos"]],
    ["/tasks?priority=medium", ["/tasks", "/tasks?priority=high", `/tasks?priority=medium&projectId=${P}`]],
    ["/access-requests", ["/access-requests?status=declined"]],
  ])("from %s it is refused when the filters change", async (from, others) => {
    const cursor = await nextCursor(from);
    expect((await get("pm", withQuery(from, { cursor }))).statusCode).toBe(200);
    for (const path of others) expect(await refused(path, cursor)).toEqual([path, 400, "INVALID_CURSOR"]);
  });

  it("a default written out is the same list", async () => {
    const cursor = await nextCursor("/access-requests");
    expect((await get("pm", withQuery("/access-requests?status=pending", { cursor }))).statusCode).toBe(200);
  });

  it.each(["0000", "10000"])("year %s is 400, never 500", async (year) => {
    const real = JSON.parse(Buffer.from(await nextCursor("/projects"), "base64url").toString()) as { k: string };
    const forged = Buffer.from(JSON.stringify({ ...real, k: `${year}${real.k.slice(4)}` })).toString("base64url");
    expect(await refused("/projects", forged)).toEqual(["/projects", 400, "INVALID_CURSOR"]);
  });
});

describe("unfiled", () => {
  it.each(["unfiled=false", "unfiled=1", "unfiled=true&folderName=Selects"])("%s is 400", async (query) => {
    const response = await get("pm", `${videos}?${query}`);
    expect([response.statusCode, response.json().code]).toEqual([400, "VALIDATION_ERROR"]);
  });
});

describe("projects list queries", () => {
  it("reads assignments of the projects on the page only", async () => {
    statements.length = 0;
    expect((await get("editor", "/projects?limit=2")).statusCode).toBe(200);
    const assignments = statements.filter((text) =>
      /^select "project_member_assignments"\."project_id" from "project_member_assignments"/.test(text),
    );
    const assignedTasks = statements.filter((text) => /^select distinct "project_id" from "tasks"/.test(text));
    expect([assignments.length, assignedTasks.length]).toEqual([1, 1]);
    expect(assignments[0]).toContain('"project_member_assignments"."project_id" in (');
    expect(assignedTasks[0]).toContain('"tasks"."project_id" in (');
  });
});

describe("query count", () => {
  async function cost(who: Who, path: string, key: string, limit: number) {
    const before = queries;
    const response = await get(who, withQuery(path, { limit }));
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()[key]).toHaveLength(limit);
    return queries - before;
  }

  it.each([
    ["pm", "/projects", "projects", 50],
    ["pm", "/tasks", "tasks", 50],
    ["pm", videos, "assets", 50],
    ["client", videos, "assets", 12],
    ["pm", "/access-requests", "requests", 35],
  ] as const)("%s %s costs the same for one row and many", async (who, path, key, many) => {
    const one = await cost(who, path, key, 1);
    expect(one).toBeGreaterThan(0);
    expect(await cost(who, path, key, many)).toBe(one);
  });
});

/** B6h: archived work is off the table outside the studio, however a list is paged. */
describe("archived deliverables are hidden outside", () => {
  it("from a client, whose pages stay full", async () => {
    const { rows } = await handle.pool.query<{ id: string }>(
      `select distinct d.id from deliverables d join versions v on v.deliverable_id = d.id
        where d.project_id = '${P}' and d.is_archived and d.deleted_at is null and v.is_client_visible and v.deleted_at is null`,
    );
    expect(rows.length).toBeGreaterThan(0);
    const { ids, bodies } = await walk("client", videos, "assets", 3);
    expect(ids.filter((id) => rows.some((row) => row.id === id))).toEqual([]);
    const sizes = bodies.map((body) => (JSON.parse(body) as { assets: unknown[] }).assets.length);
    expect(sizes.slice(0, -1)).toEqual(sizes.slice(0, -1).map(() => 3));
  });

  it("from a share-link guest", async () => {
    await handle.db.update(deliverables).set({ isArchived: true }).where(eq(deliverables.id, "asset-a"));
    await handle.db.update(versions).set({ isClientVisible: true }).where(eq(versions.id, "version-a"));
    const response = await app.inject({ method: "GET", url: "/api/v1/share/token-a" });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain("asset-a");
  });
});
