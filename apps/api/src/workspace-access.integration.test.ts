/**
 * A5.3b PR 4: who may use notifications, search, the studio, team reads,
 * billing and payouts. One denial per route, search scoped to what the caller
 * may view, the read-only allowlist, and page cost that does not grow.
 */
import {
  clientProjectAccess,
  deliverables,
  eq,
  generateId,
  payoutRequests,
  projectMemberAssignments,
  projects,
  tasks,
  users,
  versions,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app, handle, PASSWORD, startHarness, stopHarness } from "../test/fixtures.js";

type Who = "owner" | "pm" | "editor" | "outsider" | "tasked" | "scriptwriter" | "client" | "stranger";
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** `editor` is assigned to project-a, `tasked` holds one task in it, `stranger` is not a member. */
const PEOPLE = {
  pm: "project_manager",
  editor: "editor",
  outsider: "editor",
  tasked: "editor",
  scriptwriter: "scriptwriter",
  client: "client_reviewer",
  stranger: null,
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

const as = (who: Who, method: Method, url: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { ...HEADERS, cookie: cookies[who] },
    ...(payload ? { payload } : {}),
  });

async function read<T>(who: Who, url: string): Promise<T> {
  const response = await as(who, "GET", url);
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as T;
}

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
    const role = PEOPLE[who];
    if (role) {
      await db.insert(workspaceMembers).values({
        id: `m-${who}`,
        workspaceId: "a",
        userId: user!.id,
        role,
        clientId: who === "client" ? "client-a" : null,
      });
    }
    cookies[who] = await signIn(email);
  }
  cookies.owner = await signIn("maya@starship.test");

  const [task] = await db.select().from(tasks).where(eq(tasks.id, "task-a"));
  backlog = task!.statusId;
  await db.insert(projects).values({
    id: "project-other",
    workspaceId: "a",
    name: "Aurora elsewhere",
    description: "Cinnamon",
  });
  await db.insert(projectMemberAssignments).values({
    id: "assigned-editor",
    workspaceId: "a",
    projectId: "project-a",
    memberId: "m-editor",
  });
  await db.insert(clientProjectAccess).values({
    id: generateId(),
    workspaceId: "a",
    clientId: "client-a",
    memberId: "m-client",
    projectId: "project-a",
  });
  await db.insert(tasks).values({
    id: "task-mine",
    workspaceId: "a",
    projectId: "project-a",
    statusId: backlog,
    assigneeId: userIds.tasked,
    title: "Aurora pickup",
  });
  await db.insert(deliverables).values({
    id: "asset-mine",
    workspaceId: "a",
    projectId: "project-a",
    taskId: "task-mine",
    name: "Aurora internal cut",
  });
  await db.insert(payoutRequests).values({
    id: "payout-editor",
    workspaceId: "a",
    editorUserId: userIds.editor,
    amountCents: 100,
    payoutMethod: "Wise",
    payoutDetails: "editor account",
  });
}, 60_000);
afterAll(stopHarness);
beforeEach(async () => {
  await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
});

const lock = () => handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));

const PROFILE = { rateMode: "per_task", rateCents: 1, currency: "USD" };
const TIP = () => ({ editorUserId: userIds.editor, entryType: "tip", amountCents: 1, currency: "USD", note: "tip" });
const REQUEST = { amountCents: 1, payoutMethod: "Wise", payoutDetails: "account" };
const LAYOUT = { root: { props: {} }, content: [] };
const APPROVE = { status: "approved", expectedRowVersion: 0 };

describe("one refusal per route", () => {
  it.each<[Who, Method, string, number, (() => object)?]>([
    ["stranger", "GET", "/current", 403],
    ["stranger", "GET", "/search?q=Aurora", 403],
    ["stranger", "GET", "/notifications", 403],
    ["stranger", "POST", "/notifications/notification-a/read", 403],
    ["stranger", "POST", "/notifications/read-all", 403],
    ["stranger", "GET", "/notification-preferences", 403],
    ["stranger", "PATCH", "/notification-preferences", 403, () => ({ emailDailyDigest: false })],
    // Someone else's notification does not exist for the caller.
    ["pm", "POST", "/notifications/notification-a/read", 404],
    ["client", "GET", "/activity", 403],
    ["editor", "GET", "/activity", 403],
    ["scriptwriter", "GET", "/activity", 403],
    ["client", "GET", "/dashboard/layout", 403],
    ["client", "PUT", "/dashboard/layout", 403, () => LAYOUT],
    ["editor", "GET", "/members", 403],
    ["editor", "GET", "/clients", 403],
    ["editor", "POST", "/clients", 403, () => ({ name: "New" })],
    ["editor", "GET", "/audit-logs", 403],
    ["pm", "GET", "/billing", 403],
    ["pm", "GET", "/billing/invoices", 403],
    ["scriptwriter", "GET", "/payouts/summary", 403],
    ["client", "GET", "/payouts/summary", 403],
    ["pm", "PATCH", "/payouts/settings", 403, () => ({ payoutsEnabled: true })],
    ["pm", "PUT", "/payouts/profiles/user-a", 403, () => PROFILE],
    ["pm", "POST", "/payouts/ledger", 403, TIP],
    ["pm", "POST", "/payouts/requests", 403, () => REQUEST],
    ["pm", "PATCH", "/payouts/requests/payout-editor", 403, () => APPROVE],
    ["editor", "PATCH", "/payouts/requests/payout-editor", 403, () => APPROVE],
    // Another editor's request does not exist for them.
    ["outsider", "PATCH", "/payouts/requests/payout-editor", 404, () => APPROVE],
    ["owner", "PATCH", "/payouts/requests/nope", 404, () => APPROVE],
  ])("%s %s %s → %i", async (who, method, url, code, payload) => {
    const response = await as(who, method, url, payload?.());
    expect(response.statusCode, response.body).toBe(code);
  });
});

describe("read-only workspace", () => {
  it.each<[Who, Method, string, (() => object)?]>([
    ["pm", "POST", "/clients", () => ({ name: "New" })],
    ["editor", "PUT", "/dashboard/layout", () => LAYOUT],
    ["owner", "PATCH", "/payouts/settings", () => ({ payoutsEnabled: true })],
    ["owner", "PUT", "/payouts/profiles/user-a", () => PROFILE],
    ["owner", "POST", "/payouts/ledger", TIP],
    ["editor", "POST", "/payouts/requests", () => REQUEST],
    ["owner", "PATCH", "/payouts/requests/payout-editor", () => APPROVE],
  ])("%s may not %s %s", async (who, method, url, payload) => {
    await lock();
    const response = await as(who, method, url, payload?.());
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toMatchObject({ code: "FORBIDDEN", reason: "read_only" });
  });

  it("still reads, and still manages notifications", async () => {
    await lock();
    for (const url of ["/billing", "/payouts/summary", "/members", "/audit-logs", "/dashboard/layout", "/activity"]) {
      expect([url, (await as("owner", "GET", url)).statusCode]).toEqual([url, 200]);
    }
    expect((await as("client", "POST", "/notifications/read-all")).statusCode).toBe(200);
    expect((await as("client", "PATCH", "/notification-preferences", { emailDailyDigest: false })).statusCode).toBe(200);
  });
});

interface Hits {
  projects: { id: string }[];
  tasks: { id: string }[];
  videos: { id: string; title: string }[];
}

describe("search holds only what the caller may view", () => {
  const found = async (who: Who, q = "Aurora") => {
    const hits = await read<Hits>(who, `/search?q=${q}`);
    const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();
    return { projects: ids(hits.projects), tasks: ids(hits.tasks), videos: ids(hits.videos) };
  };

  it("managers find everything", async () => {
    expect(await found("pm")).toEqual({
      projects: ["project-a", "project-other"],
      tasks: ["task-a", "task-mine"],
      videos: ["asset-a", "asset-mine"],
    });
  });

  it("staff find their projects, and task holders only their task's videos", async () => {
    expect(await found("editor")).toEqual({
      projects: ["project-a"],
      tasks: ["task-a", "task-mine"],
      videos: ["asset-a", "asset-mine"],
    });
    expect(await found("tasked")).toEqual({
      projects: ["project-a"],
      tasks: ["task-mine"],
      videos: ["asset-mine"],
    });
    expect(await found("outsider")).toEqual({ projects: [], tasks: [], videos: [] });
  });

  it("clients find what was shared with them, by name only", async () => {
    expect(await found("client")).toEqual({ projects: ["project-a"], tasks: [], videos: ["asset-a"] });
    const hits = await read<Hits>("client", "/search?q=Aurora");
    expect(Object.keys(hits.projects[0]!).sort()).toEqual(["id", "name", "status"]);
    expect(Object.keys(hits.videos[0]!).sort()).toEqual(["id", "projectId", "title"]);

    // A description is internal: matching it would confirm what it says.
    await handle.db.update(projects).set({ description: "Saffron" }).where(eq(projects.id, "project-a"));
    expect((await found("client", "Saffron")).projects).toEqual([]);
    expect((await found("pm", "Saffron")).projects).toEqual(["project-a"]);
  });
});

describe("_perm", () => {
  type Perm = { actions: string[]; denied?: Record<string, string> };
  type Summary = { _perm: Perm; requests: { id: string; _perm: Perm }[] };

  it("says what each caller may do in payouts", async () => {
    const summary = async (who: Who) => {
      const body = await read<Summary>(who, "/payouts/summary");
      return { page: body._perm, row: body.requests.find((r) => r.id === "payout-editor")!._perm };
    };
    const owner = await summary("owner");
    expect(owner.page.actions).toContain("manage_payouts");
    expect(owner.row.actions).toEqual(expect.arrayContaining(["payout_settle", "payout_reject"]));
    const pm = await summary("pm");
    expect(pm.page.actions).not.toContain("manage_payouts");
    expect(pm.row.actions).not.toContain("payout_settle");
    expect((await summary("editor")).page.actions).toContain("request_payout");

    await lock();
    const locked = await summary("owner");
    expect(locked.page.denied).toMatchObject({ manage_payouts: "read_only" });
    expect(locked.row.denied).toMatchObject({ payout_settle: "read_only", payout_reject: "read_only" });
  });

  it("is on the current, billing and notification responses", async () => {
    const actions = async (who: Who, url: string) => (await read<{ _perm: Perm }>(who, url))._perm.actions;
    expect(await actions("owner", "/current")).toEqual(expect.arrayContaining(["view_billing", "view_team"]));
    expect(await actions("editor", "/current")).not.toContain("view_team");
    expect(await actions("owner", "/billing")).toEqual(expect.arrayContaining(["billing_pay"]));
    expect(await actions("client", "/notification-preferences")).toContain("manage_notifications");
  });
});

describe("page cost", () => {
  it("asks the database as often for fifty rows as for one", async () => {
    const { db } = handle;
    const add = async (from: number, to: number) => {
      for (let n = from; n < to; n++) {
        const id = `many-${n}`;
        await db.insert(projects).values({ id, workspaceId: "a", name: `Nimbus ${n}` });
        await db.insert(clientProjectAccess).values({
          id: generateId(),
          workspaceId: "a",
          clientId: "client-a",
          memberId: "m-client",
          projectId: id,
        });
        await db.insert(tasks).values({ id, workspaceId: "a", projectId: id, statusId: backlog, title: `Nimbus ${n}` });
        await db.insert(deliverables).values({ id, workspaceId: "a", projectId: id, name: `Nimbus ${n}` });
        await db.insert(versions).values({
          id,
          workspaceId: "a",
          deliverableId: id,
          versionNumber: 1,
          originalKey: `a/${id}.mp4`,
          uploadedBy: userIds.editor,
          isClientVisible: true,
        });
        await db.insert(users).values({ id, name: `Editor ${n}`, email: `${id}@starship.test` });
        await db.insert(workspaceMembers).values({ id, workspaceId: "a", userId: id, role: "editor" });
        await db.insert(payoutRequests).values({
          id,
          workspaceId: "a",
          editorUserId: id,
          amountCents: 1,
          payoutMethod: "Wise",
          payoutDetails: id,
        });
      }
    };
    const pages: [Who, string][] = [
      ["owner", "/search?q=Nimbus&limit=50"],
      ["client", "/search?q=Nimbus&limit=50"],
      ["owner", "/payouts/summary"],
      ["owner", "/members"],
    ];
    const measure = async () => {
      const counts: number[] = [];
      for (const [who, url] of pages) {
        const spy = vi.spyOn(handle.pool, "query");
        await read(who, url);
        counts.push(spy.mock.calls.length);
        spy.mockRestore();
      }
      return counts;
    };

    await add(0, 1);
    const one = await measure();
    await add(1, 50);
    const fifty = await measure();
    expect((await read<Hits>("client", "/search?q=Nimbus&limit=50")).videos).toHaveLength(50);
    expect((await read<{ requests: unknown[] }>("owner", "/payouts/summary")).requests).toHaveLength(50);
    for (const count of one) expect(count).toBeGreaterThan(0);
    expect(fifty).toEqual(one);
  }, 120_000);
});
