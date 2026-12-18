/**
 * A5.3b PR 3: who may see and change projects, folders, tasks, the workflow and
 * workload. One denial per route, lists scoped to what `view` allows, and list
 * cost that does not grow.
 */
import {
  clientProjectAccess,
  deliverables,
  editorLedgerEntries,
  eq,
  generateId,
  projectFolders,
  projectMemberAssignments,
  projects,
  reviewRequests,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeTestDatabase, app, handle, PASSWORD, startHarness, stopHarness } from "../test/fixtures.js";

type Who = "owner" | "pm" | "editor" | "outsider" | "tasked" | "client";

/** `editor` is assigned to project-a; `tasked` only holds one task in it. */
const PEOPLE = {
  pm: "project_manager",
  editor: "editor",
  outsider: "editor",
  tasked: "editor",
  client: "client_reviewer",
} as const;

const cookies = {} as Record<Who, string>;
const userIds = {} as Record<Who, string>;
const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
let backlog = "";

async function signIn(email: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: HEADERS,
    payload: { email, password: PASSWORD },
  });
  return [response.headers["set-cookie"] ?? []]
    .flat()
    .map((entry) => entry.split(";")[0])
    .join("; ");
}

const as = (who: Who, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { ...HEADERS, cookie: cookies[who] },
    ...(payload ? { payload } : {}),
  });

beforeAll(async () => {
  await startHarness();
  const { db } = handle;
  for (const who of Object.keys(PEOPLE) as (keyof typeof PEOPLE)[]) {
    const email = `${who}@starship.test`;
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: HEADERS,
      payload: { name: who, email, password: PASSWORD },
    });
    const [user] = await db.update(users).set({ emailVerified: true }).where(eq(users.email, email)).returning();
    userIds[who] = user!.id;
    await db.insert(workspaceMembers).values({
      id: `m-${who}`,
      workspaceId: "a",
      userId: user!.id,
      role: PEOPLE[who],
      clientId: who === "client" ? "client-a" : null,
    });
    cookies[who] = await signIn(email);
  }
  cookies.owner = await signIn("maya@starship.test");

  await db.insert(projects).values({ id: "project-other", workspaceId: "a", name: "Elsewhere" });
  await db.insert(clientProjectAccess).values({
    id: generateId(),
    workspaceId: "a",
    clientId: "client-a",
    memberId: "m-client",
    projectId: "project-a",
  });
  await as("pm", "PUT", "/projects/project-a/member-assignments", { memberId: "m-editor", assigned: true });
  const [task] = await db.select().from(tasks).where(eq(tasks.id, "task-a"));
  backlog = task!.statusId;
  await db.insert(tasks).values([
    { id: "task-mine", workspaceId: "a", projectId: "project-a", statusId: backlog, assigneeId: userIds.tasked, title: "Mine" },
    { id: "task-other", workspaceId: "a", projectId: "project-other", statusId: backlog, title: "Other" },
  ]);
  await db.insert(projectFolders).values([
    { id: "folder-own", workspaceId: "a", projectId: "project-a", name: "Selects" },
  ]);
  await db.insert(deliverables).values({
    id: "asset-mine",
    workspaceId: "a",
    projectId: "project-a",
    taskId: "task-mine",
    folderName: "Selects",
    name: "Tasked cut",
  });
  await analyzeTestDatabase();
}, 60_000);
afterAll(stopHarness);
beforeEach(async () => {
  await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
});

const lock = () => handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
const status = async (who: Who, method: Parameters<typeof as>[1], url: string, payload?: object) =>
  (await as(who, method, url, payload)).statusCode;

const taskIds = async (who: Who, query = "") => {
  const response = await as(who, "GET", `/tasks${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return (response.json() as { tasks: { id: string }[] }).tasks.map((t) => t.id).sort();
};
const projectIds = async (who: Who) => {
  const response = await as(who, "GET", "/projects");
  expect(response.statusCode, response.body).toBe(200);
  return (response.json() as { projects: { id: string }[] }).projects.map((p) => p.id).sort();
};

describe("lists hold what the caller may view", () => {
  const all = ["task-a", "task-mine", "task-other"];

  it("projects and tasks", async () => {
    expect(await projectIds("owner")).toEqual(["project-a", "project-other"]);
    expect(await projectIds("editor")).toEqual(["project-a"]);
    expect(await projectIds("tasked")).toEqual(["project-a"]);
    expect(await projectIds("outsider")).toEqual([]);
    expect(await taskIds("owner")).toEqual(all);
    expect(await taskIds("pm")).toEqual(all);
    expect(await taskIds("editor")).toEqual(["task-a", "task-mine"]);
    expect(await taskIds("tasked")).toEqual(["task-mine"]);
    expect(await taskIds("outsider")).toEqual([]);
    expect(await status("client", "GET", "/tasks")).toBe(403);
    expect(await status("client", "GET", "/projects")).toBe(403);
    expect(await status("outsider", "GET", "/tasks?projectId=project-a")).toBe(404);
  });

  it("board, counts and export are scoped the same way", async () => {
    const kanban = await as("tasked", "GET", "/tasks/kanban");
    expect(kanban.statusCode, kanban.body).toBe(200);
    const board = kanban.json() as {
      columns: Record<string, { tasks: { id: string }[]; totalCount: number }>;
    };
    expect(Object.values(board.columns).flatMap((c) => c.tasks.map((t) => t.id))).toEqual(["task-mine"]);
    expect(Object.values(board.columns).reduce((sum, c) => sum + c.totalCount, 0)).toBe(1);

    const projectList = await as("tasked", "GET", "/projects");
    expect(projectList.statusCode, projectList.body).toBe(200);
    const list = projectList.json() as { projects: { totalTasks: number }[] };
    expect(list.projects.map((p) => p.totalTasks)).toEqual([1]);

    const csv = await as("tasked", "GET", "/tasks/export.csv");
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain("task-mine");
    expect(csv.body).not.toContain("task-a");
    expect(await status("outsider", "GET", "/tasks/export.csv?projectId=project-a")).toBe(404);
    expect(await status("client", "GET", "/tasks/export.csv")).toBe(403);
  });

  it("a task alone shows only the folders of that task's videos", async () => {
    const names = async (who: Who) => {
      const response = await as(who, "GET", "/projects/project-a/folders");
      expect(response.statusCode, response.body).toBe(200);
      return (response.json() as { folders: { name: string }[] }).folders.map((f) => f.name);
    };
    expect(await names("tasked")).toEqual(["Selects"]);
    expect((await names("editor")).length).toBeGreaterThan(1);
  });
});

describe("per route", () => {
  it("projects: staff see theirs, owners and PMs manage", async () => {
    expect(await status("editor", "GET", "/projects/project-a")).toBe(200);
    expect(await status("tasked", "GET", "/projects/project-a")).toBe(200);
    expect(await status("outsider", "GET", "/projects/project-a")).toBe(404);
    expect(await status("client", "GET", "/projects/project-a")).toBe(403);
    expect(await status("editor", "POST", "/projects", { name: "Mine" })).toBe(403);
    expect(await status("editor", "PATCH", "/projects/project-a", { name: "Taken" })).toBe(403);
    expect(await status("outsider", "PATCH", "/projects/project-a", { name: "Taken" })).toBe(404);
    expect(await status("editor", "DELETE", "/projects/project-a")).toBe(403);
    expect(await status("pm", "PATCH", "/projects/project-a", { description: "ok" })).toBe(200);
  });

  it("a project with review history is refused, not a server error", async () => {
    const { db } = handle;
    const versionId = generateId();
    await db.insert(projects).values({ id: "project-reviewed", workspaceId: "a", name: "Reviewed" });
    await db
      .insert(deliverables)
      .values({ id: "asset-reviewed", workspaceId: "a", projectId: "project-reviewed", name: "Cut" });
    await db.insert(versions).values({
      id: versionId,
      workspaceId: "a",
      deliverableId: "asset-reviewed",
      versionNumber: 1,
      originalKey: "a/reviewed",
      uploadedBy: userIds.pm,
    });
    await db.insert(reviewRequests).values({
      id: generateId(),
      workspaceId: "a",
      projectId: "project-reviewed",
      deliverableId: "asset-reviewed",
      versionId,
      stage: "internal",
      statusBefore: "draft",
      requestedBy: userIds.pm,
    });

    const response = await as("owner", "DELETE", "/projects/project-reviewed");
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json()).toMatchObject({ code: "PROJECT_HAS_REVIEW_HISTORY" });
  });

  it("folders and project members", async () => {
    expect(await status("outsider", "GET", "/projects/project-a/folders")).toBe(404);
    expect(await status("client", "GET", "/projects/project-a/folders")).toBe(403);
    expect(await status("client", "GET", "/projects/project-a/members")).toBe(403);
    expect(await status("outsider", "POST", "/projects/project-a/folders", { name: "x" })).toBe(404);
    expect(await status("tasked", "POST", "/projects/project-a/folders", { name: "x" })).toBe(403);
    expect(await status("editor", "POST", "/projects/project-a/folders", { name: "Edits" })).toBe(201);
    expect(await status("editor", "DELETE", "/projects/project-a/folders/folder-own")).toBe(403);
    expect(await status("outsider", "GET", "/projects/project-a/members")).toBe(404);
    expect(await status("editor", "GET", "/projects/project-a/members")).toBe(200);
  });

  it("tasks: move and delete follow the task", async () => {
    const move = { statusId: backlog, position: 0, expectedRowVersion: 0 };
    expect(await status("outsider", "POST", "/tasks/task-a/move", move)).toBe(404);
    expect(await status("client", "POST", "/tasks/task-a/move", move)).toBe(404);
    expect(await status("tasked", "POST", "/tasks/task-a/move", move)).toBe(404);
    expect(await status("tasked", "POST", "/tasks/task-mine/move", move)).toBe(200);
    expect(await status("outsider", "DELETE", "/tasks/task-a")).toBe(404);
    expect(await status("client", "DELETE", "/tasks/task-a")).toBe(404);

    const [approved] = await handle.db
      .insert(workflowStatuses)
      .values({ id: "st-approved", workspaceId: "a", label: "Signed off", systemCategory: "approved", position: 90 })
      .returning();
    await handle.db.insert(tasks).values({
      id: "task-closed",
      workspaceId: "a",
      projectId: "project-a",
      statusId: approved!.id,
      title: "Closed",
    });
    expect(await status("editor", "DELETE", "/tasks/task-closed")).toBe(403);
    expect(await status("pm", "DELETE", "/tasks/task-closed")).toBe(200);
  });

  it("workflow, custom fields and workload", async () => {
    const column = { label: "Grade", systemCategory: "in_progress", color: "#123456" };
    const field = { name: "Codec", key: "codec", fieldType: "text" };
    expect(await status("editor", "GET", "/workflow-statuses")).toBe(200);
    expect(await status("client", "GET", "/workflow-statuses")).toBe(403);
    expect(await status("editor", "POST", "/workflow-statuses", column)).toBe(403);
    expect(await status("editor", "PATCH", `/workflow-statuses/${backlog}`, { label: "x" })).toBe(403);
    expect(await status("editor", "GET", "/custom-fields")).toBe(200);
    expect(await status("client", "GET", "/custom-fields")).toBe(403);
    expect(await status("editor", "POST", "/custom-fields", field)).toBe(403);
    expect(await status("editor", "GET", "/workload")).toBe(403);
    expect(await status("editor", "GET", "/workload?myProjectsOnly=true")).toBe(200);
    expect(await status("client", "GET", "/workload?myProjectsOnly=true")).toBe(403);
    expect(await status("editor", "GET", "/workload/export.csv")).toBe(403);
    expect(await status("pm", "GET", "/workload")).toBe(200);
  });

  it("a read-only workspace still reads and exports, and changes nothing", async () => {
    await lock();
    for (const url of ["/projects", "/projects/project-a", "/tasks", "/tasks/export.csv", "/invitations", "/workload"]) {
      expect([url, await status("pm", "GET", url)]).toEqual([url, 200]);
    }
    for (const [method, url, body] of [
      ["POST", "/projects", { name: "x" }],
      ["DELETE", "/projects/project-a", undefined],
      ["DELETE", "/tasks/task-a", undefined],
      ["DELETE", "/invitations/invite-a", undefined],
    ] as const) {
      const response = await as("owner", method, url, body);
      expect([url, response.statusCode]).toEqual([url, 403]);
      expect(response.json()).toMatchObject({ reason: "read_only" });
    }
  });
});

describe("deleting a project with finished work", () => {
  let next = 0;

  /** A project holding one video in `state`. */
  async function projectWith(state: { status?: "draft" | "approved"; deliveredAt?: Date }) {
    const id = `finished-${++next}`;
    await handle.db.insert(projects).values({ id, workspaceId: "a", name: id });
    await handle.db.insert(deliverables).values({ id: `asset-${id}`, workspaceId: "a", projectId: id, name: id, ...state });
    return id;
  }
  const exists = async (id: string) =>
    (await handle.db.select().from(projects).where(eq(projects.id, id))).length === 1;

  it.each([
    ["approved", { status: "approved" as const }],
    ["delivered", { deliveredAt: new Date() }],
  ])("is refused for %s videos, and nothing is removed", async (_name, state) => {
    const id = await projectWith(state);
    const response = await as("owner", "DELETE", `/projects/${id}`);
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json()).toMatchObject({ code: "PROJECT_HAS_APPROVED_DELIVERABLES" });
    expect(await exists(id)).toBe(true);
    expect(await handle.db.select().from(deliverables).where(eq(deliverables.projectId, id))).toHaveLength(1);
  });

  it.each(["project", "task"] as const)("is refused for a ledger entry on the %s alone", async (scope) => {
    const id = await projectWith({ status: "draft" });
    await handle.db.insert(tasks).values({ id: `task-${id}`, workspaceId: "a", projectId: id, statusId: backlog, title: id });
    await handle.db.insert(editorLedgerEntries).values({
      id: `entry-${id}`,
      workspaceId: "a",
      editorUserId: userIds.editor,
      entryType: "earning",
      accrualMode: "per_task",
      amountCents: 500,
      note: "Task earning",
      ...(scope === "project" ? { projectId: id } : { taskId: `task-${id}` }),
    });
    const response = await as("owner", "DELETE", `/projects/${id}`);
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json()).toMatchObject({ code: "LEDGER_ENTRIES_EXIST" });
    expect(await exists(id)).toBe(true);
    const [entry] = await handle.db.select().from(editorLedgerEntries).where(eq(editorLedgerEntries.id, `entry-${id}`));
    expect(entry).toMatchObject({ deliverableId: null, reviewRequestId: null });
    expect(scope === "project" ? entry!.projectId : entry!.taskId).not.toBeNull();
  });

  it("is refused for a ledger entry on one of its videos alone", async () => {
    const id = await projectWith({ status: "draft" });
    await handle.db.insert(editorLedgerEntries).values({
      id: `entry-${id}`,
      workspaceId: "a",
      editorUserId: userIds.editor,
      deliverableId: `asset-${id}`,
      entryType: "adjustment",
      amountCents: 500,
      note: "Revision fee",
    });
    const response = await as("owner", "DELETE", `/projects/${id}`);
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json()).toMatchObject({ code: "LEDGER_ENTRIES_EXIST" });
    expect(await exists(id)).toBe(true);
  });

  it("refuses deleting a task a per-task earning points at, and keeps both", async () => {
    const id = await projectWith({ status: "draft" });
    await handle.db.insert(tasks).values({ id: `task-${id}`, workspaceId: "a", projectId: id, statusId: backlog, title: id });
    await handle.db.insert(editorLedgerEntries).values({
      id: `entry-${id}`,
      workspaceId: "a",
      editorUserId: userIds.editor,
      projectId: id,
      taskId: `task-${id}`,
      entryType: "earning",
      accrualMode: "per_task",
      amountCents: 500,
      note: "Task earning",
    });
    const response = await as("owner", "DELETE", `/tasks/task-${id}`);
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json()).toMatchObject({ code: "LEDGER_ENTRIES_EXIST" });
    expect(await handle.db.select().from(tasks).where(eq(tasks.id, `task-${id}`))).toHaveLength(1);
    expect(await handle.db.select().from(editorLedgerEntries).where(eq(editorLedgerEntries.taskId, `task-${id}`))).toHaveLength(1);
  });

  it("is allowed while its videos are drafts", async () => {
    const id = await projectWith({ status: "draft" });
    expect(await status("pm", "DELETE", `/projects/${id}`)).toBe(200);
    expect(await exists(id)).toBe(false);
  });
});

describe("per-folder assignment (deferred)", () => {
  const assignments = () =>
    handle.db.select().from(projectMemberAssignments).where(eq(projectMemberAssignments.memberId, "m-outsider"));
  const put = (body: object) =>
    as("pm", "PUT", "/projects/project-other/member-assignments", { memberId: "m-outsider", ...body });

  it("refuses a folderName and writes nothing", async () => {
    for (const folderName of ["Selects", null]) {
      expect((await put({ assigned: true, folderName })).statusCode).toBe(400);
    }
    expect(await assignments()).toEqual([]);
  });

  it("shows a folder-era row as assigned, and removing it removes the access", async () => {
    await handle.db.insert(projectMemberAssignments).values({
      id: "legacy",
      workspaceId: "a",
      projectId: "project-other",
      memberId: "m-outsider",
      folderName: "Selects",
    });
    const list = await as("pm", "GET", "/projects/project-other/members");
    expect(list.statusCode, list.body).toBe(200);
    const member = (list.json() as { members: { id: string; isAssignedToProject: boolean }[] }).members.find(
      (m) => m.id === "m-outsider",
    );
    expect(member).toMatchObject({ isAssignedToProject: true });
    expect(member).not.toHaveProperty("assignedFolders");
    expect((await put({ assigned: false })).statusCode).toBe(200);
    expect(await assignments()).toEqual([]);
  });
});

describe("_perm", () => {
  type Perm = { actions: string[] };
  it("says what each caller may do", async () => {
    const read = async <T>(who: Who, url: string) => {
      const response = await as(who, "GET", url);
      expect(response.statusCode, response.body).toBe(200);
      return response.json() as T;
    };
    const tasksFor = async (who: Who) =>
      (await read<{ tasks: { id: string; _perm: Perm }[] }>(who, "/tasks")).tasks.find((t) => t.id === "task-mine")!
        ._perm.actions;
    expect(await tasksFor("pm")).toEqual(expect.arrayContaining(["update", "delete", "assign"]));
    expect(await tasksFor("tasked")).toEqual(expect.arrayContaining(["update", "delete"]));
    expect(await tasksFor("tasked")).not.toContain("assign");

    const project = (who: Who) =>
      read<{ project: { _perm: Perm }; _perm: Perm }>(who, "/projects/project-a");
    expect((await project("pm")).project._perm.actions).toEqual(
      expect.arrayContaining(["create_task", "assign", "manage_access"]),
    );
    expect((await project("pm"))._perm.actions).toContain("view_team");
    expect((await project("tasked")).project._perm.actions).not.toContain("create_task");
    expect((await project("editor"))._perm.actions).not.toContain("view_team");

    await lock();
    expect((await project("pm")).project._perm.actions).not.toContain("create_task");
    expect(await tasksFor("pm")).not.toContain("update");
  });
});

describe("list cost", () => {
  it("asks the database as often for fifty rows as for one", async () => {
    const { db } = handle;
    await db.insert(projects).values({ id: "project-many", workspaceId: "a", name: "Many" });
    await as("pm", "PUT", "/projects/project-many/member-assignments", { memberId: "m-editor", assigned: true });
    const addTasks = async (count: number) => {
      for (let n = 0; n < count; n++) {
        await db.insert(tasks).values({
          id: generateId(),
          workspaceId: "a",
          projectId: "project-many",
          statusId: backlog,
          title: "Row",
          position: `z${generateId()}`,
        });
      }
    };
    const measure = async () => {
      const counts: Record<string, number> = {};
      const shown: number[] = [];
      for (const who of ["owner", "editor"] as const) {
        for (const path of ["/tasks?projectId=project-many&limit=100", "/tasks/kanban?projectId=project-many&limitPerColumn=100", "/projects"]) {
          const spy = vi.spyOn(handle.pool, "query");
          const response = await as(who, "GET", path);
          counts[`${who} ${path}`] = spy.mock.calls.length;
          spy.mockRestore();
          expect(response.statusCode, response.body).toBe(200);
          const body = response.json() as {
            tasks?: unknown[];
            columns?: Record<string, { tasks: unknown[] }>;
            projects?: { id: string; totalTasks: number }[];
          };
          shown.push(
            body.tasks?.length ??
              (body.columns
                ? Object.values(body.columns).reduce((sum, c) => sum + c.tasks.length, 0)
                : body.projects!.find((p) => p.id === "project-many")!.totalTasks),
          );
        }
      }
      return { counts, shown: [...new Set(shown)] };
    };

    await addTasks(1);
    await analyzeTestDatabase();
    const one = await measure();
    await addTasks(49);
    await analyzeTestDatabase();
    const fifty = await measure();
    expect([one.shown, fifty.shown]).toEqual([[1], [50]]);
    for (const [list, count] of Object.entries(one.counts)) expect(count, list).toBeGreaterThan(0);
    expect(fifty.counts).toEqual(one.counts);
  }, 60_000);
});
