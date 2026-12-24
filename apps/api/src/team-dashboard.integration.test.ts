/**
 * The team dashboard, its drill-in and CSV, and Home (DASHBOARDS-CUSTOMISATION-PLAN
 * §5, §8): one definition of each number, and nobody told more than they may load.
 */
import {
  and,
  auditLogs,
  deliverables,
  eq,
  generateId,
  projectFiles,
  projects,
  tasks,
  users,
  workflowStatuses,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { startOfWeek } from "@repo/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

const ZONE = "Asia/Kolkata";
const HOUR = 3_600_000;
const week = () => startOfWeek(new Date(), ZONE).getTime();

async function task(assignee: Who, category: string, due: number | null = null) {
  const id = generateId();
  await handle.db.insert(tasks).values({
    id,
    workspaceId: "a",
    projectId: "project-a",
    statusId: `status-a-${category}`,
    assigneeId: ids[assignee],
    title: `${assignee} ${category}`,
    dueAt: due === null ? null : new Date(Date.now() + due * HOUR),
  });
  return id;
}

async function delivery(at: number, payee: Who | null, taskId: string | null = null) {
  const id = generateId();
  await handle.db.insert(deliverables).values({
    id,
    workspaceId: "a",
    projectId: "project-a",
    taskId,
    name: `cut ${id}`,
    payableEditorId: payee ? ids[payee] : null,
    deliveredAt: new Date(at),
  });
  return id;
}

let approved = "";

beforeAll(async () => {
  await startReviewsHarness();
  await handle.db.update(workspaces).set({ timeZone: ZONE }).where(eq(workspaces.id, "a"));
  await world();
  await task("editor", "in_progress", -2);
  await task("editor", "changes_requested", 5);
  await task("editor", "in_review", 100);
  await task("editor2", "in_progress", 1);
  approved = await task("editor2", "approved", -30);
  // This week: one for the payee, one for the task's assignee. Last week: one.
  await delivery(week() + 1000, "editor");
  await delivery(week() + 1000, null, approved);
  await delivery(week() - 1000, "editor");
}, 120_000);
afterAll(stopHarness);

interface Person {
  userId: string;
  name: string;
  inProgress: number;
  inReview: number;
  overdue: number;
  dueSoon: number;
  deliveredThisWeek: number;
  workload: number;
  inactive: boolean;
  lastActivityAt: string | null;
}

const get = async (who: Who, url: string) => {
  const response = await as(who, "GET", url);
  expect(response.statusCode, `${url} ${response.body}`).toBe(200);
  return json(response);
};
const dashboard = async (query = "limit=100") => (await get("pm", `/team-dashboard?${query}`)) as {
  people: Person[];
  nextCursor: string | null;
  summary: Record<string, number> & { alerts: Record<string, number> };
};
const personOf = (people: Person[], who: Who) => people.find((person) => person.userId === ids[who])!;

/** The same numbers, counted in memory from every row. */
async function counted(userId: string) {
  const statuses = new Map((await handle.db.select().from(workflowStatuses)).map((s) => [s.id, s.systemCategory]));
  const all = (await handle.db.select().from(tasks).where(eq(tasks.workspaceId, "a"))).filter((t) => t.projectId);
  const gone = new Set((await handle.db.select().from(projects)).filter((p) => p.deletedAt).map((p) => p.id));
  const mine = all.filter((t) => t.assigneeId === userId && !gone.has(t.projectId));
  const open = mine.filter((t) => !["approved", "delivered", "archived"].includes(statuses.get(t.statusId)!));
  const delivered = (await handle.db.select().from(deliverables).where(eq(deliverables.workspaceId, "a"))).filter(
    (d) =>
      !d.deletedAt &&
      !gone.has(d.projectId) &&
      d.deliveredAt &&
      d.deliveredAt.getTime() >= week() &&
      (d.payableEditorId ?? all.find((t) => t.id === d.taskId)?.assigneeId) === userId,
  );
  const now = Date.now();
  return {
    inProgress: mine.filter((t) => ["in_progress", "changes_requested"].includes(statuses.get(t.statusId)!)).length,
    inReview: mine.filter((t) => statuses.get(t.statusId) === "in_review").length,
    overdue: open.filter((t) => t.dueAt && t.dueAt.getTime() < now).length,
    dueSoon: open.filter((t) => t.dueAt && t.dueAt.getTime() >= now && t.dueAt.getTime() <= now + 48 * HOUR).length,
    deliveredThisWeek: delivered.length,
    workload: open.length,
  };
}

describe("team dashboard numbers", () => {
  it("equal a count of the rows, for each person", async () => {
    const { people } = await dashboard();
    const members = (await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.workspaceId, "a"))).filter(
      (m) => m.role !== "client_reviewer",
    );
    expect(people.map((p) => p.userId).sort()).toEqual(members.map((m) => m.userId).sort());
    for (const person of people) expect(person, person.name).toMatchObject(await counted(person.userId));
    expect(personOf(people, "editor").deliveredThisWeek).toBe(1);
    expect(personOf(people, "editor2").deliveredThisWeek).toBe(1);
  });

  it("do not change when an approved task is edited", async () => {
    const before = personOf((await dashboard()).people, "editor2");
    await handle.db.update(tasks).set({ title: "Edited", updatedAt: new Date() }).where(eq(tasks.id, approved));
    expect(personOf((await dashboard()).people, "editor2")).toEqual(before);
  });

  it("take last activity from one's own acts, not from another's edit", async () => {
    const before = personOf((await dashboard()).people, "editor2");
    await handle.db.update(tasks).set({ updatedAt: new Date(Date.now() + HOUR) }).where(eq(tasks.assigneeId, ids.editor2));
    expect(personOf((await dashboard()).people, "editor2").lastActivityAt).toBe(before.lastActivityAt);
    const at = new Date();
    await handle.db.insert(auditLogs).values({
      id: generateId(),
      workspaceId: "a",
      actorUserId: ids.editor2,
      action: "task.moved",
      targetType: "task",
      targetId: approved,
      createdAt: at,
    });
    expect(personOf((await dashboard()).people, "editor2").lastActivityAt).toBe(at.toISOString());
  });

  it("are the same on the workload page, which an edit no longer moves", async () => {
    await handle.db.update(tasks).set({ updatedAt: new Date(Date.now() + HOUR) }).where(eq(tasks.id, approved));
    const rows = (await dashboard()).people;
    const { editors } = await get("pm", "/workload");
    for (const row of rows) {
      const old = editors.find((e: { userId: string }) => e.userId === row.userId);
      expect(old, row.name).toMatchObject({
        activeCount: row.workload,
        overdue: row.overdue,
        dueSoon: row.dueSoon,
        inReview: row.inReview,
        deliveredThisWeek: row.deliveredThisWeek,
        lastActivityAt: row.lastActivityAt,
        isInactive48h: row.inactive,
      });
    }
  });

  it("are the same in the drill-in, the CSV and the person's own Home", async () => {
    const row = personOf((await dashboard()).people, "editor");
    const drill = await get("pm", `/team-dashboard/${ids.editor}`);
    expect(drill.person).toEqual(row);
    expect(drill.tasks.map((t: { id: string }) => t.id).length).toBe(row.workload);
    expect(drill.deliverables.length).toBeGreaterThanOrEqual(row.deliveredThisWeek);

    // Exactly these, so that a rate, an email or a payout added to a row is seen at once.
    expect(Object.keys(row).sort()).toEqual(
      ["deliveredThisWeek", "dueSoon", "inProgress", "inReview", "inactive", "lastActivityAt", "name", "overdue", "role", "userId", "workload"],
    );
    const csv = await as("pm", "GET", "/team-dashboard/export.csv");
    expect(csv.statusCode).toBe(200);
    expect(csv.body.split("\r\n")[0]).toBe(
      "Name,Role,In progress,In review,Overdue,Due soon (48h),Delivered this week,Workload,Last activity,Inactive",
    );
    expect(csv.body).toContain(
      `${row.name},editor,${row.inProgress},${row.inReview},${row.overdue},${row.dueSoon},${row.deliveredThisWeek},${row.workload},`,
    );
    const home = await get("editor", "/home");
    const own = home.widgets.find((w: { type: string }) => w.type === "my_tasks").data;
    expect(own).toMatchObject({
      inProgress: row.inProgress,
      inReview: row.inReview,
      overdue: row.overdue,
      dueSoon: row.dueSoon,
      deliveredThisWeek: row.deliveredThisWeek,
      workload: row.workload,
    });
  });
});

describe("team dashboard pages", () => {
  const sorts = ["name", "role", "inProgress", "inReview", "overdue", "dueSoon", "delivered", "workload", "lastActivity"];
  it.each(sorts)("cover everyone once, sorted by %s", async (sort) => {
    const everyone = (await dashboard()).people.map((p) => p.userId).sort();
    for (const direction of ["asc", "desc"]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await dashboard(`limit=2&sort=${sort}&direction=${direction}${cursor ? `&cursor=${cursor}` : ""}`);
        seen.push(...page.people.map((p) => p.userId));
        cursor = page.nextCursor;
      } while (cursor);
      expect([...seen].sort(), direction).toEqual(everyone);
    }
  });

  it("refuse a cursor of another order or filter", async () => {
    const { nextCursor } = await dashboard("limit=1");
    for (const query of ["sort=overdue", "role=editor", "direction=desc"]) {
      expect((await as("pm", "GET", `/team-dashboard?limit=1&${query}&cursor=${nextCursor}`)).statusCode, query).toBe(400);
    }
    expect((await as("pm", "GET", "/team-dashboard?cursor=nonsense")).statusCode).toBe(400);
  });

  it("filter by role, alert and project", async () => {
    expect((await dashboard("role=editor")).people.map((p) => p.userId).sort()).toEqual([ids.editor, ids.editor2].sort());
    const late = await dashboard("alert=overdue");
    expect(late.people.map((p) => p.userId)).toEqual([ids.editor]);
    expect(late.summary.alerts.overdue).toBe(1);
    expect((await dashboard("projectId=nothing")).people).toEqual([]);
  });

  it("ask the database the same number of times for one person as for all", async () => {
    const statements = async (url: string) => {
      const spy = vi.spyOn(handle.pool, "query");
      await get("pm", url);
      const count = spy.mock.calls.length;
      spy.mockRestore();
      return count;
    };
    expect(await statements("/team-dashboard?role=agency_owner")).toBe(await statements("/team-dashboard"));
  });
});

describe("who is told what", () => {
  it("gives a manager no email and no money", async () => {
    for (const url of ["/team-dashboard", `/team-dashboard/${ids.editor}`, "/team-dashboard/export.csv", "/home"]) {
      const { body, statusCode } = await as("pm", "GET", url);
      expect(statusCode, url).toBe(200);
      expect(body, url).not.toMatch(/@|email|payout|cents|ledger|storage|usedBytes|quota/i);
    }
  });

  it("shows storage to the owner only, and records the export", async () => {
    const home = await get("owner", "/home");
    expect(home.widgets.map((w: { type: string }) => w.type)).toContain("storage_meter");
    const rows = () =>
      handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, "team_dashboard.exported"), eq(auditLogs.actorUserId, ids.owner)));
    const before = (await rows()).length;
    await as("owner", "GET", "/team-dashboard/export.csv");
    expect((await rows()).length).toBe(before + 1);
  });

  it("keeps the dashboard from staff and clients, and an editor's Home to themselves", async () => {
    for (const url of ["/team-dashboard", `/team-dashboard/${ids.editor2}`, "/team-dashboard/export.csv"]) {
      expect((await as("editor", "GET", url)).statusCode, url).toBe(403);
      expect((await as("client", "GET", url)).statusCode, url).toBe(403);
    }
    expect((await as("client", "GET", "/home")).statusCode).toBe(403);
    const home = await as("editor", "GET", "/home");
    expect(home.statusCode).toBe(200);
    for (const other of [ids.editor2, ids.pm, ids.owner]) expect(home.body).not.toContain(other);
    expect(home.body).not.toContain("editor2 in_progress");
    expect(json(home).widgets.map((w: { type: string }) => w.type)).not.toContain("team_table");
    // Their own uploads only: another's does not move the count.
    const uploads = async (who: Who) =>
      (await get(who, "/home")).widgets
        .find((w: { type: string }) => w.type === "upload_cadence")
        .data.days.reduce((total: number, day: { count: number }) => total + day.count, 0);
    const [own, all] = [await uploads("editor"), await uploads("pm")];
    await world({ uploader: "editor2" });
    expect(await uploads("editor")).toBe(own);
    expect(await uploads("pm")).toBe(all + 1);
  });

  it("gives each role its own sections, and earnings only where the workspace pays", async () => {
    const types = async (who: Who) => (await get(who, "/home")).widgets.map((w: { type: string }) => w.type);
    const managers = ["needs_attention", "kpi_summary", "team_table", "upload_cadence"];
    const makers = ["clips_needing_revision", "due_this_week", "my_tasks"];
    expect(await types("owner")).toEqual([...managers, "storage_meter"]);
    expect(await types("pm")).toEqual(managers);
    expect(await types("writer")).toEqual(makers);
    expect(await types("editor")).toEqual([...makers, "upload_cadence"]);
    await handle.db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, "a"));
    expect(await types("editor")).toEqual([...makers, "upload_cadence", "my_earnings"]);
  });

  it("answers 404 for someone who is not of the team", async () => {
    for (const id of [ids.client, "nobody"]) expect((await as("pm", "GET", `/team-dashboard/${id}`)).statusCode).toBe(404);
  });
});

describe("one's own acts that are not a move or a video (M1, L1)", () => {
  let mine = "";
  const inactive = async () => {
    const row = personOf((await dashboard()).people, "writer");
    const csv = (await as("pm", "GET", "/team-dashboard/export.csv")).body.split("\r\n").find((line) => line.startsWith(`${row.name},`))!;
    const home = (await get("pm", "/home")).widgets.find((w: { type: string }) => w.type === "needs_attention").data;
    const old = (await get("pm", "/workload")).editors.find((e: { userId: string }) => e.userId === ids.writer);
    return {
      at: row.lastActivityAt,
      flags: [
        row.inactive,
        csv.endsWith(",YES"),
        home.inactive.some((p: { userId: string }) => p.userId === ids.writer),
        old.isInactive48h,
      ],
    };
  };
  const long = () => new Date(Date.now() - 60 * 24 * HOUR);

  beforeAll(async () => {
    await handle.db.update(workspaceMembers).set({ createdAt: long() }).where(eq(workspaceMembers.userId, ids.writer));
    mine = await task("writer", "in_progress");
    await handle.db.insert(workflowStatuses).values({ id: "status-a-doing", workspaceId: "a", label: "Doing", systemCategory: "in_progress", position: 20 });
  });

  it("do not include an edit of a task's words", async () => {
    expect((await as("writer", "PATCH", `/tasks/${mine}`, { title: "Renamed", description: "More" })).statusCode).toBe(200);
    expect(await inactive()).toEqual({ at: null, flags: [true, true, true, true] });
  });

  it("include a status moved by PATCH, everywhere the number is read", async () => {
    const moved = await as("writer", "PATCH", `/tasks/${mine}`, { statusId: "status-a-doing", expectedRowVersion: 0 });
    expect(moved.statusCode, moved.body).toBe(200);
    const after = await inactive();
    expect(after.at).not.toBeNull();
    expect(after.flags).toEqual([false, false, false, false]);
  });

  it("include a raw file they uploaded", async () => {
    const at = new Date(Date.now() + 1000);
    const id = generateId();
    await handle.db.insert(projectFiles).values({
      id,
      workspaceId: "a",
      projectId: "project-a",
      name: "take.mov",
      kind: "raw",
      mimeType: "video/quicktime",
      sizeBytes: 1,
      objectKey: `a/files/${id}`,
      uploadedBy: ids.writer,
      createdAt: at,
    });
    expect((await inactive()).at).toBe(at.toISOString());
  });
});

// Last: it fills the workspace.
describe("query counts", () => {
  it("do not grow from one editor's work to fifty more people's", async () => {
    const statements = async (who: Who, url: string) => {
      const spy = vi.spyOn(handle.pool, "query");
      await get(who, url);
      const count = spy.mock.calls.length;
      spy.mockRestore();
      return count;
    };
    const reads: [Who, string][] = [
      ["pm", "/team-dashboard?limit=100"],
      ["pm", `/team-dashboard/${ids.editor}?limit=100`],
      ["owner", "/home"],
      ["pm", "/home"],
      ["editor", "/home"],
      ["pm", "/workload"],
    ];
    const counts = async () => {
      const result: number[] = [];
      for (const [who, url] of reads) result.push(await statements(who, url));
      return result;
    };
    const before = await counts();
    for (const count of before) expect(count).toBeGreaterThan(0);

    for (let i = 0; i < 50; i += 1) {
      const userId = generateId();
      await handle.db.insert(users).values({ id: userId, name: `Extra ${i}`, email: `extra${i}@starship.test` });
      await handle.db.insert(workspaceMembers).values({ id: generateId(), workspaceId: "a", userId, role: "editor" });
      for (const assignee of [userId, ids.editor]) {
        const id = generateId();
        await handle.db.insert(tasks).values({ id, workspaceId: "a", projectId: "project-a", statusId: "status-a-changes_requested", assigneeId: assignee, title: "More" });
        await delivery(week() + 1000, null, id);
      }
    }
    expect(await counts()).toEqual(before);
  });
});
