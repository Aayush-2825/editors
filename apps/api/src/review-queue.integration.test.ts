/**
 * GET /review-queue (B3 plan §5.4). The oracle: for every kind of staff caller,
 * the union of all pages of a view equals what `authorize` allows them one row
 * at a time, in the order due soonest, undated last, then id. Due dates tie to
 * the microsecond on purpose.
 */
import { loadActor, loadPolicyContext, authorize } from "@repo/authz";
import { createRepository } from "@repo/db";
import {
  clients,
  deliverables,
  eq,
  generateId,
  projects,
  reviewRequestReviewers,
  reviewRequests,
  tasks,
  versions,
  workspaces,
} from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeTestDatabase, app, handle } from "../test/fixtures.js";
import { as, cookies, HEADERS, ids, json, startReviewsHarnessWith, stopHarness, type Who } from "../test/reviews-harness.js";

/** Lets a test refuse `view` on one row the query returns. */
const gate = vi.hoisted(() => ({ denied: new Set<string>() }));

vi.mock("@repo/authz", async (importOriginal) => {
  const real = await importOriginal<typeof import("@repo/authz")>();
  const guarded: typeof real.authorize = (ctx, resource, action) =>
    gate.denied.has(`${resource.kind}:${resource.id}`)
      ? { allow: false, status: 404, reason: "visibility" }
      : real.authorize(ctx, resource, action);
  return { ...real, authorize: guarded };
});

const VIEWS = ["needs_review", "revisions", "ready_for_client", "approved", "delivered"] as const;
type View = (typeof VIEWS)[number];
type Kind = View | "draft";

/** Two share a microsecond, two more differ by one inside the same millisecond. */
const DUES = [
  "2026-05-01T00:00:00.000000Z",
  "2026-06-01T10:00:00.000500Z",
  "2026-06-01T10:00:00.000501Z",
  "2026-06-01T10:00:00.000501Z",
  "2026-06-01T10:00:00.000502Z",
  null,
  null,
];

const ARCHIVED_PROJECT = "project-z";

const signed: string[] = [];
const storage = {
  presignGetObject: async (key: string) => {
    signed.push(key);
    return `https://signed.test/${key}`;
  },
} as unknown as StorageClient;

interface Made {
  id: string;
  versionId: string;
  taskId: string | null;
  requestId: string | null;
  name: string;
  posterKey: string;
}
const made: Made[] = [];

interface Options {
  project: string;
  kind: Kind;
  due?: string | null;
  /** Where the due date lives; `task` is the fallback when the request has none. */
  dueOn?: "request" | "task";
  assignee?: Who | null;
  noTask?: boolean;
  stage?: "internal" | "client";
  seats?: { who: Who; state?: "pending" | "approved" }[];
  archived?: boolean;
  deleted?: boolean;
  trashed?: boolean;
}

async function setDue(table: "tasks" | "review_requests", id: string, due: string) {
  // Through the driver as text: a `Date` would drop the microseconds.
  await handle.pool.query(`update ${table} set due_at = $1::timestamptz where id = $2`, [due, id]);
}

async function item(options: Options): Promise<Made> {
  const { project, kind, due = null } = options;
  const id = generateId();
  const versionId = generateId();
  const taskId = options.noTask ? null : generateId();
  const name = `cut-${made.length}-${project}`;
  const posterKey = `workspaces/a/derived/${versionId}/poster.jpg`;
  if (taskId) {
    await handle.db.insert(tasks).values({
      id: taskId,
      workspaceId: "a",
      projectId: project,
      statusId: "status-a-in_progress",
      assigneeId: options.assignee ? ids[options.assignee] : null,
      title: name,
    });
  }
  await handle.db.insert(deliverables).values({
    id,
    workspaceId: "a",
    projectId: project,
    taskId,
    name,
    createdById: ids.editor,
    isArchived: options.archived ?? false,
    deletedAt: options.deleted ? new Date() : null, purgeAfter: options.deleted ? new Date() : null,
    deliveredAt: kind === "delivered" ? new Date() : null,
  });
  const reviewStatus = {
    draft: "draft",
    needs_review: "in_review",
    revisions: "changes_requested",
    ready_for_client: "internal_approved",
    approved: "approved",
    delivered: "approved",
  } as const;
  await handle.db.insert(versions).values({
    id: versionId,
    workspaceId: "a",
    deliverableId: id,
    versionNumber: 1,
    originalKey: `workspaces/a/originals/${versionId}.mp4`,
    posterKey,
    fpsNum: 25,
    fpsDen: 1,
    durationFrames: 250,
    uploadedBy: ids.editor,
    processingStatus: options.trashed ? "trashed" : "ready",
    reviewStatus: reviewStatus[kind],
  });
  await handle.db.update(deliverables).set({ currentVersionId: versionId }).where(eq(deliverables.id, id));

  let requestId: string | null = null;
  if (kind === "needs_review" || kind === "revisions" || kind === "ready_for_client") {
    requestId = generateId();
    const status = { needs_review: "open", revisions: "changes_requested", ready_for_client: "approved" } as const;
    await handle.db.insert(reviewRequests).values({
      id: requestId,
      workspaceId: "a",
      projectId: project,
      deliverableId: id,
      versionId,
      stage: options.stage ?? "internal",
      status: status[kind],
      statusBefore: "draft",
      requestedBy: ids.editor,
      closedAt: kind === "needs_review" ? null : new Date("2026-04-02T00:00:00Z"),
    });
    if (options.seats) {
      await handle.db.insert(reviewRequestReviewers).values(
        options.seats.map((seat) => ({
          id: generateId(),
          workspaceId: "a",
          requestId: requestId!,
          userId: ids[seat.who],
          state: seat.state ?? "pending",
        })),
      );
    }
  }
  if (due) {
    if (options.dueOn === "request" && requestId && kind === "needs_review") await setDue("review_requests", requestId, due);
    else if (taskId) await setDue("tasks", taskId, due);
  }
  const result = { id, versionId, taskId, requestId, name, posterKey };
  made.push(result);
  return result;
}

const ASSIGNEES: Record<string, (Who | null)[]> = {
  "project-a": ["editor", "pm", null],
  "project-c": ["editor2", "writer", null],
  "project-d": ["editor2", "pm", null],
};

beforeAll(async () => {
  await startReviewsHarnessWith(storage);
  const { db } = handle;
  await db.insert(clients).values([
    { id: "client-c", workspaceId: "a", name: "Cedar Co" },
    { id: "client-z", workspaceId: "a", name: "Zephyr Archive" },
  ]);
  await db.insert(projects).values([
    { id: "project-c", workspaceId: "a", name: "Cedar film", clientId: "client-c" },
    { id: "project-d", workspaceId: "a", name: "Delta film" },
    // Archived: its deliverables are in no view, count and facet. Its client and
    // assignee (owner2) appear nowhere else.
    { id: ARCHIVED_PROJECT, workspaceId: "a", name: "Zephyr film", clientId: "client-z", status: "archived" },
  ]);
  expect(
    (await as("pm", "PUT", "/projects/project-c/member-assignments", { memberId: "m-writer", assigned: true })).statusCode,
  ).toBe(200);

  for (const view of VIEWS) {
    for (const [p, project] of ["project-a", "project-c", "project-d"].entries()) {
      for (const [n, due] of DUES.entries()) {
        const assignee = ASSIGNEES[project]![(n + p) % 3]!;
        await item({
          project,
          kind: view,
          due,
          dueOn: n % 2 === 0 ? "request" : "task",
          // The task-scoped editor needs rows of their own in every view.
          assignee,
          stage: n % 3 === 0 ? "client" : "internal",
        });
      }
    }
    await item({ project: "project-a", kind: view, noTask: true });
    await item({ project: "project-a", kind: view, archived: true, assignee: "editor" });
    await item({ project: "project-a", kind: view, deleted: true, assignee: "editor" });
    await item({ project: "project-a", kind: view, trashed: true, assignee: "editor" });
  }
  await item({ project: "project-a", kind: "draft", assignee: "editor" });
  for (const view of VIEWS) await item({ project: ARCHIVED_PROJECT, kind: view, due: DUES[0], assignee: "owner2" });
  await analyzeTestDatabase();
}, 180_000);
afterAll(stopHarness);
beforeEach(() => {
  gate.denied.clear();
  signed.length = 0;
});

interface Row {
  id: string;
  version_id: string;
  review_status: string;
  delivered: boolean;
  open_request: string | null;
  due: string | null;
  assignee_id: string | null;
  client_id: string | null;
}

/** Every listable deliverable of the workspace, unpaged, as `authorize` sees it for `who`. */
async function expected(who: Who) {
  const { rows } = await handle.pool.query<Row>(`
    select d.id, v.id as version_id, v.review_status, d.delivered_at is not null as delivered,
      rr.id as open_request, t.assignee_id, p.client_id,
      to_char(coalesce(rr.due_at, t.due_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as due
    from deliverables d
    join versions v on v.id = d.current_version_id and v.deleted_at is null and v.processing_status <> 'trashed'
    join projects p on p.id = d.project_id
    left join tasks t on t.id = d.task_id
    left join review_requests rr on rr.version_id = v.id and rr.status = 'open'
    where d.workspace_id = 'a' and d.deleted_at is null and not d.is_archived and p.status <> 'archived'`);
  const repo = createRepository(handle.db).scoped({ workspaceId: "a" });
  const actor = (await loadActor(repo, { userId: ids[who] }))!;
  const policy = await loadPolicyContext(repo, actor, {
    deliverableIds: rows.map((row) => row.id),
    versionIds: rows.map((row) => row.version_id),
  });
  const manager = who === "owner" || who === "pm";
  const viewOf = (row: Row): View | null => {
    if (row.open_request) return "needs_review";
    if (row.review_status === "changes_requested") return "revisions";
    if (row.review_status === "internal_approved") return manager ? "ready_for_client" : null;
    if (row.review_status === "approved") return row.delivered ? "delivered" : "approved";
    return null;
  };
  const key = (row: Row) => `${row.due ?? "9999"} ${row.id}`;
  return rows
    .filter(
      (row) =>
        authorize(policy, { kind: "deliverable", id: row.id }, "view").allow &&
        authorize(policy, { kind: "version", id: row.version_id }, "view").allow,
    )
    .sort((a, b) => (key(a) < key(b) ? -1 : 1))
    .flatMap((row) => {
      const view = viewOf(row);
      return view ? [{ ...row, view }] : [];
    });
}

type Expected = Awaited<ReturnType<typeof expected>>;
const idsIn = (rows: Expected, view: View) => rows.filter((row) => row.view === view).map((row) => row.id);
const sizes = (rows: Expected) => Object.fromEntries(VIEWS.map((view) => [view, idsIn(rows, view).length]));

async function get(who: Who, query: string) {
  const response = await as(who, "GET", `/review-queue?${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return json(response);
}

/** Every page of a view. */
async function walk(who: Who, view: View, limit: number, filter = "") {
  const items: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  let cursor: string | null = null;
  let counts: unknown;
  do {
    const body = await get(who, `view=${view}&limit=${limit}${filter}${cursor ? `&cursor=${cursor}` : ""}`);
    expect(body.items.length).toBeLessThanOrEqual(limit);
    items.push(...body.items);
    counts = body.counts;
    cursor = body.nextCursor;
  } while (cursor && items.length <= made.length);
  return { items, ids: items.map((row) => row.deliverableId as string), counts };
}

const CALLERS = ["owner", "pm", "editor", "editor2", "writer"] as const;

describe("review queue oracle", () => {
  it("has a fixture worth testing: ties, undated rows, and callers who see different slices", async () => {
    const owner = await expected("owner");
    const needs = owner.filter((row) => row.view === "needs_review");
    expect(needs.filter((row) => row.due === "2026-06-01T10:00:00.000501").length).toBeGreaterThan(1);
    expect(needs.filter((row) => row.due === null).length).toBeGreaterThan(1);
    for (const view of VIEWS) expect(idsIn(owner, view).length).toBeGreaterThan(10);
    for (const who of ["editor", "editor2", "writer"] as const) {
      const seen = await expected(who);
      expect(idsIn(seen, "needs_review").length).toBeGreaterThan(0);
      expect(seen.length).toBeLessThan(owner.length);
      expect(idsIn(seen, "ready_for_client")).toEqual([]);
    }
  });

  it.each(CALLERS)("%s: all pages of each view equal the unpaged expectation, and so do the counts", async (who) => {
    const rows = await expected(who);
    for (const view of VIEWS) {
      // 1 lands a page edge on every tie.
      for (const limit of [1, 3, 100]) {
        const result = await walk(who, view, limit);
        expect([view, limit, result.ids]).toEqual([view, limit, idsIn(rows, view)]);
        expect(result.counts).toEqual(sizes(rows));
      }
    }
  }, 120_000);

  it.each(CALLERS)("%s: filters narrow the rows and the counts alike", async (who) => {
    const rows = await expected(who);
    const filters: [string, (row: Expected[number]) => boolean][] = [
      ["&assigneeId=me", (row) => row.assignee_id === ids[who]],
      ["&assigneeId=none", (row) => row.assignee_id === null],
      [`&assigneeId=${ids.editor2}`, (row) => row.assignee_id === ids.editor2],
      ["&clientId=client-c", (row) => row.client_id === "client-c"],
      ["&clientId=client-c&assigneeId=none", (row) => row.client_id === "client-c" && row.assignee_id === null],
    ];
    for (const [filter, keep] of filters) {
      const kept = rows.filter(keep);
      for (const view of VIEWS) {
        const result = await walk(who, view, 4, filter);
        expect([filter, view, result.ids]).toEqual([filter, view, idsIn(kept, view)]);
        expect(result.counts).toEqual(sizes(kept));
      }
    }
  }, 120_000);

  it("reviewer=me keeps the requests where the caller holds a pending seat", async () => {
    const pending = await item({ project: "project-a", kind: "needs_review", seats: [{ who: "pm" }, { who: "owner2" }] });
    await item({ project: "project-a", kind: "needs_review", seats: [{ who: "pm", state: "approved" }, { who: "owner2" }] });
    await item({ project: "project-a", kind: "revisions", seats: [{ who: "pm" }] });
    const body = await get("pm", "view=needs_review&reviewer=me");
    expect(body.items.map((row: { deliverableId: string }) => row.deliverableId)).toEqual([pending.id]);
    expect(body.counts).toEqual({ needs_review: 1, revisions: 0, ready_for_client: 0, approved: 0, delivered: 0 });
  });
});

describe("review queue rows", () => {
  it("describes a row: version, poster, who is waited on and since when, due date and assignee", async () => {
    const open = await item({
      project: "project-c",
      kind: "needs_review",
      stage: "client",
      due: "2026-01-01T00:00:00.000000Z",
      dueOn: "request",
      assignee: "writer",
    });
    const [request] = await handle.db.select().from(reviewRequests).where(eq(reviewRequests.id, open.requestId!));
    const body = await get("owner", "view=needs_review&limit=1");
    expect(body.items[0]).toEqual({
      deliverableId: open.id,
      name: open.name,
      projectId: "project-c",
      projectName: "Cedar film",
      client: { id: "client-c", name: "Cedar Co" },
      version: {
        id: open.versionId,
        versionNumber: 1,
        durationFrames: 250,
        fpsNum: 25,
        fpsDen: 1,
        posterUrl: `https://signed.test/${open.posterKey}`,
      },
      status: "in_review",
      waitingOn: "client",
      waitingSince: request!.createdAt.toISOString(),
      dueAt: "2026-01-01T00:00:00.000Z",
      assignee: { id: ids.writer, name: "writer" },
    });
  });

  it("says who is waited on in the other views", async () => {
    const of = async (view: View) => (await get("owner", `view=${view}&limit=1`)).items[0];
    for (const view of ["revisions", "ready_for_client"] as const) {
      expect(await of(view)).toMatchObject({ waitingOn: "team", waitingSince: "2026-04-02T00:00:00.000Z" });
    }
    for (const view of ["approved", "delivered"] as const) {
      expect(await of(view)).toMatchObject({ status: "approved", waitingOn: null, waitingSince: null });
    }
  });

  it("signs no poster that is not this workspace's", async () => {
    const poisoned = await item({ project: "project-a", kind: "needs_review", due: "2025-01-01T00:00:00Z" });
    await handle.db.update(versions).set({ posterKey: "workspaces/b/derived/x/poster.jpg" }).where(eq(versions.id, poisoned.versionId));
    const body = await get("owner", "view=needs_review&limit=1");
    expect(body.items[0].deliverableId).toBe(poisoned.id);
    expect(body.items[0].version.posterUrl).toBeNull();
    expect(signed).toEqual([]);
  });

  it.each(["deliverable", "version"] as const)("leaves out a row whose %s `authorize` refuses, unsigned", async (kind) => {
    const hidden = await item({ project: "project-a", kind: "needs_review", due: "2024-01-01T00:00:00Z" });
    gate.denied.add(`${kind}:${kind === "version" ? hidden.versionId : hidden.id}`);
    const body = await get("owner", "view=needs_review&limit=2");
    expect(body.items).toHaveLength(1);
    expect(body.items[0].deliverableId).not.toBe(hidden.id);
    expect(signed).not.toContain(hidden.posterKey);
    await handle.db.update(deliverables).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(deliverables.id, hidden.id));
  });
});

describe("review queue facets and leaks", () => {
  const names = (list: { name: string }[]) => list.map((entry) => entry.name);

  it.each(["owner", "pm"] as const)("%s: an archived project's deliverables are in no view, count or facet", async (who) => {
    const archived = made.filter((row) => row.name.endsWith(`-${ARCHIVED_PROJECT}`));
    expect(archived).toHaveLength(VIEWS.length);
    for (const view of VIEWS) {
      const body = await get(who, `view=${view}&limit=100`);
      for (const row of archived) expect(body.items.map((r: { deliverableId: string }) => r.deliverableId)).not.toContain(row.id);
      expect(body.items.map((r: { projectId: string }) => r.projectId)).not.toContain(ARCHIVED_PROJECT);
      expect(body.counts).toEqual(sizes(await expected(who)));
      expect(body.facets.clients.map((c: { id: string }) => c.id)).not.toContain("client-z");
      expect(body.facets.assignees.map((a: { id: string }) => a.id)).not.toContain(ids.owner2);
    }
    // Filtering to the archived project's client or assignee finds nothing, and counts nothing.
    for (const filter of ["&clientId=client-z", `&assigneeId=${ids.owner2}`]) {
      const body = await get(who, `view=approved&limit=100${filter}`);
      expect([filter, body.items]).toEqual([filter, []]);
      expect(body.counts).toEqual({ needs_review: 0, revisions: 0, ready_for_client: 0, approved: 0, delivered: 0 });
    }
  });

  it("facets name the assignees and clients of what the caller may see", async () => {
    for (const who of CALLERS) {
      const rows = await expected(who);
      const { facets } = await get(who, "view=approved&assigneeId=none");
      const assigneeIds = new Set(rows.flatMap((row) => row.assignee_id ?? []));
      expect([who, facets.assignees.map((a: { id: string }) => a.id).sort()]).toEqual([who, [...assigneeIds].sort()]);
      const manager = who === "owner" || who === "pm";
      const clientIds = manager ? new Set(rows.flatMap((row) => row.client_id ?? [])) : new Set<string>();
      expect([who, facets.clients.map((c: { id: string }) => c.id).sort()]).toEqual([who, [...clientIds].sort()]);
    }
    expect(names((await get("owner", "view=approved")).facets.clients)).toEqual(["Aurora client", "Cedar Co"]);
  });

  it("a task-scoped editor's rows, counts and facets name nothing outside their tasks", async () => {
    const visible = new Set((await expected("editor2")).map((row) => row.id));
    for (const view of VIEWS) {
      const response = await as("editor2", "GET", `/review-queue?view=${view}&limit=100`);
      expect(response.statusCode, response.body).toBe(200);
      for (const row of made.filter((row) => !visible.has(row.id))) {
        expect(response.body).not.toContain(row.id);
        expect(response.body).not.toContain(`"${row.name}"`);
      }
      // No task of theirs is in project A, so nothing of it or its client appears.
      expect(response.body).not.toMatch(/Aurora|project-a|client-a/);
      expect(json(response).facets).toEqual({ assignees: [{ id: ids.editor2, name: "editor2" }], clients: [] });
    }
  });

  it("carries no email address for anyone", async () => {
    for (const view of VIEWS) {
      const response = await as("owner", "GET", `/review-queue?view=${view}&limit=100`);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).not.toMatch(/@|email/i);
    }
  });

  it("is 403 for a client, 401 unauthenticated, and 403 on a workspace the caller is not in", async () => {
    const client = await as("client", "GET", "/review-queue?view=needs_review");
    expect(client.statusCode, client.body).toBe(403);
    const url = "/api/v1/workspace/review-queue?view=needs_review";
    const anonymous = await app.inject({ method: "GET", url, headers: HEADERS });
    expect(anonymous.statusCode, anonymous.body).toBe(401);
    const elsewhere = await app.inject({
      method: "GET",
      url,
      headers: { ...HEADERS, "x-workspace-slug": "studio-b", cookie: cookies.owner },
    });
    expect(elsewhere.statusCode, elsewhere.body).toBe(403);
  });

  it("still lists in a read-only workspace", async () => {
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      expect((await get("editor", "view=needs_review")).items.length).toBeGreaterThan(0);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
  });

  it("lists needs_review when no view is named", async () => {
    const ids = async (query: string) =>
      (await get("owner", query)).items.map((row: { deliverableId: string }) => row.deliverableId);
    expect(await ids("limit=3")).toEqual(await ids("view=needs_review&limit=3"));
  });

  it.each([
    "view=drafts",
    "view=approved&limit=101",
    "view=approved&reviewer=pm",
    "view=approved&assigneeId=%00",
    "view=approved&clientId=%00",
  ])("refuses the query %j with 400", async (query) => {
    const response = await as("owner", "GET", `/review-queue?${query}`);
    expect(response.statusCode, response.body).toBe(400);
  });

  it("refuses a cursor of another view or filter", async () => {
    const { nextCursor } = await get("owner", "view=approved&limit=1");
    for (const query of ["view=delivered", "view=approved&assigneeId=me", "view=approved&clientId=client-c", "view=approved&reviewer=me"]) {
      const response = await as("owner", "GET", `/review-queue?${query}&cursor=${nextCursor}`);
      expect([query, response.statusCode, response.json().code]).toEqual([query, 400, "INVALID_CURSOR"]);
    }
  });
});
