/**
 * A5.3b: who may use notifications, search, the studio, team reads, billing,
 * payouts, chat, scripts, guides and library. One denial per route, search scoped to what the caller
 * may view, the read-only allowlist, and page cost that does not grow.
 */
import {
  channelMembers,
  channels,
  clientProjectAccess,
  deliverables,
  eq,
  generateId,
  payoutRequests,
  projectMemberAssignments,
  projects,
  scriptComments,
  scripts,
  scriptVersions,
  studioGuides,
  tasks,
  users,
  versions,
  workspaceMembers,
  workspaceResources,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeTestDatabase, app, handle, inviteUser, PASSWORD, startHarness, stopHarness } from "../test/fixtures.js";

type Who = "owner" | "pm" | "editor" | "outsider" | "tasked" | "scriptwriter" | "client" | "stranger";
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Perm = { actions: string[]; denied?: Record<string, string> };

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
    const user = { id: (await inviteUser({ email, name: who, headers: HEADERS })).userId };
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
  await db.insert(versions).values({ id: "version-mine", workspaceId: "a", deliverableId: "asset-mine", versionNumber: 1, originalKey: "k", uploadedBy: userIds.editor });
  await db.insert(payoutRequests).values({
    id: "payout-editor",
    workspaceId: "a",
    editorUserId: userIds.editor,
    amountCents: 100,
    payoutMethod: "Wise",
    payoutDetails: "editor account",
  });
  await analyzeTestDatabase();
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
const MESSAGE = { body: "hello" };
const COMMENT = { blockId: "intro", body: "note" };
const CONVERT = { idempotencyKey: "workspace-access-key" };
const RESOURCE = { title: "LUT", fileName: "a.cube", url: "https://x.test/a.cube" };

describe("one refusal per route", () => {
  it.each<[Who, Method, string, number, (() => object)?]>([
    ["stranger", "GET", "/current", 403],
    ["stranger", "GET", "/search?q=Aurora", 403],
    ["stranger", "GET", "/notifications", 403],
    ["stranger", "GET", "/inbox?tab=updates", 403],
    ["stranger", "GET", "/inbox/count", 403],
    ["stranger", "POST", "/inbox/notification-a/read", 403, () => ({ read: true })],
    ["stranger", "POST", "/inbox/notification-a/archive", 403],
    ["pm", "POST", "/inbox/notification-a/archive", 404],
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
    // Chat, scripts, guides and library.
    ["client", "GET", "/channels", 403],
    ["client", "GET", "/channels/channel-a/messages", 403],
    ["client", "POST", "/channels/channel-a/read", 403],
    ["client", "POST", "/channels/channel-a/messages", 403, () => MESSAGE],
    ["client", "POST", "/dms", 403, () => ({ recipientUserId: "user-a" })],
    ["client", "PATCH", "/messages/message-a", 403, () => MESSAGE],
    ["client", "DELETE", "/messages/message-a", 403],
    ["client", "POST", "/messages/message-a/reactions", 403, () => ({ emoji: "+1" })],
    ["editor", "PATCH", "/messages/message-a/pin", 403, () => ({ pinned: true })],
    ["editor", "DELETE", "/messages/message-a", 403],
    ["editor", "POST", "/channels", 403, () => ({ kind: "workspace", name: "mine" })],
    ["client", "GET", "/scripts", 403],
    ["client", "GET", "/scripts/script-a", 403],
    ["client", "POST", "/scripts/script-a/comments", 403, () => COMMENT],
    ["client", "PATCH", "/scripts/script-a/comments/script-comment-a/resolve", 403],
    ["editor", "POST", "/scripts", 403, () => ({ title: "New" })],
    ["editor", "PATCH", "/scripts/script-a", 403, () => ({ title: "Taken" })],
    ["editor", "POST", "/scripts/script-a/versions", 403, () => ({ label: "v2" })],
    ["editor", "POST", "/scripts/script-a/versions/script-version-a/restore", 403],
    ["scriptwriter", "POST", "/scripts/script-a/approve", 403, () => ({ decision: "approved" })],
    ["scriptwriter", "POST", "/scripts/script-a/convert-to-project", 403, () => CONVERT],
    ["client", "GET", "/guides", 403],
    ["client", "POST", "/guides/guide-a/read", 403],
    ["editor", "POST", "/guides", 403, () => ({ title: "New" })],
    ["editor", "PATCH", "/guides/guide-a", 403, () => ({ title: "Taken" })],
    ["client", "GET", "/library", 403],
    ["editor", "POST", "/library", 403, () => RESOURCE],
    ["editor", "DELETE", "/library/resource-a", 403],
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
    ["owner", "POST", "/channels", () => ({ kind: "workspace", name: "new" })],
    ["editor", "POST", "/channels/channel-a/messages", () => MESSAGE],
    ["owner", "DELETE", "/messages/message-a"],
    ["owner", "PATCH", "/messages/message-a/pin", () => ({ pinned: true })],
    ["owner", "POST", "/scripts", () => ({ title: "New" })],
    ["editor", "POST", "/scripts/script-a/comments", () => COMMENT],
    ["owner", "POST", "/scripts/script-a/approve", () => ({ decision: "approved" })],
    ["owner", "POST", "/scripts/script-a/convert-to-project", () => CONVERT],
    ["owner", "POST", "/guides", () => ({ title: "New" })],
    ["owner", "POST", "/library", () => RESOURCE],
    ["owner", "DELETE", "/library/resource-a"],
  ])("%s may not %s %s", async (who, method, url, payload) => {
    await lock();
    const response = await as(who, method, url, payload?.());
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toMatchObject({ code: "FORBIDDEN", reason: "read_only" });
  });

  it("still reads, and still manages notifications", async () => {
    await lock();
    const reads = ["/billing", "/payouts/summary", "/members", "/audit-logs", "/dashboard/layout", "/activity"];
    for (const url of [...reads, "/channels", "/channels/channel-a/messages", "/scripts", "/guides", "/library"]) {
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

describe("chat and scripts stay inside the caller's projects", () => {
  beforeAll(async () => {
    const { db } = handle;
    await db.insert(channels).values({
      id: "channel-other",
      workspaceId: "a",
      kind: "project",
      name: "elsewhere",
      projectId: "project-other",
    });
    await db.insert(scripts).values({
      id: "script-other",
      workspaceId: "a",
      title: "Elsewhere",
      visibility: "project",
      projectId: "project-other",
    });
  });

  it("hides another project's channel and script from an editor who is not on it", async () => {
    const ids = async (who: Who, url: string, key: "channels" | "scripts") =>
      (await read<Record<string, { id: string }[]>>(who, url))[key]!.map((row) => row.id);
    for (const who of ["editor", "tasked", "outsider"] as const) {
      expect(await ids(who, "/channels", "channels")).not.toContain("channel-other");
      expect(await ids(who, "/scripts", "scripts")).not.toContain("script-other");
      expect((await as(who, "GET", "/channels/channel-other/messages")).statusCode).toBe(403);
      expect((await as(who, "GET", "/scripts/script-other")).statusCode).toBe(403);
    }
    expect(await ids("pm", "/channels", "channels")).toContain("channel-other");
    expect(await ids("pm", "/scripts", "scripts")).toContain("script-other");
  });

  it("refuses writes to a script the caller cannot open, as GET does", async () => {
    const { db } = handle;
    const [owner] = await db.select({ id: users.id }).from(users).where(eq(users.email, "maya@starship.test"));
    await db.insert(scriptVersions).values({
      id: "version-other",
      workspaceId: "a",
      scriptId: "script-other",
      versionNumber: 1,
      label: "v1",
    });
    await db.insert(scriptComments).values({
      id: "comment-other",
      workspaceId: "a",
      scriptId: "script-other",
      blockId: "b1",
      authorUserId: owner!.id,
      body: "Hello",
    });
    const base = "/scripts/script-other";
    const writes: [Who, Method, string, object?][] = [
      ["scriptwriter", "PATCH", base, { title: "Taken" }],
      ["scriptwriter", "POST", `${base}/versions`, { label: "v2" }],
      ["scriptwriter", "POST", `${base}/versions/version-other/restore`],
      ["editor", "POST", `${base}/comments`, COMMENT],
      ["editor", "PATCH", `${base}/comments/comment-other/resolve`],
    ];
    for (const [who, method, url, body] of writes) {
      expect((await as(who, method, url, body)).statusCode, `${who} ${method} ${url}`).toBe(403);
    }
    const [row] = await db.select().from(scripts).where(eq(scripts.id, "script-other"));
    expect(row!.title).toBe("Elsewhere");
    // Not-found still answers 404 before the row rule.
    expect((await as("scriptwriter", "PATCH", "/scripts/nope", { title: "x" })).statusCode).toBe(404);
    // A caller who may open it still writes.
    expect((await as("pm", "PATCH", base, { title: "Renamed" })).statusCode).toBe(200);
  });

  describe("the live document is the only source of a script (SV1b)", () => {
    const STORED = { yjsState: "AQIDBA==", plainText: "What the live server stored" };
    const content = async () => {
      const [row] = await handle.db.select().from(scripts).where(eq(scripts.id, "script-a"));
      return { yjsState: row!.yjsState, plainText: row!.plainText, title: row!.title };
    };
    beforeEach(async () => {
      await handle.db.update(scripts).set({ ...STORED, title: "Pilot" }).where(eq(scripts.id, "script-a"));
    });

    it("refuses script content in an update, and writes nothing of it", async () => {
      for (const body of [{ yjsState: "AAA=" }, { plainText: "Taken" }, { title: "Taken", yjsState: "AAA=", plainText: "" }]) {
        const res = await as("scriptwriter", "PATCH", "/scripts/script-a", body);
        expect([res.statusCode, res.json().code], JSON.stringify(body)).toEqual([422, "SCRIPT_CONTENT_NOT_ACCEPTED"]);
        expect(await content()).toEqual({ ...STORED, title: "Pilot" });
      }
      expect((await as("scriptwriter", "PATCH", "/scripts/script-a", { title: "Renamed" })).statusCode).toBe(200);
      expect(await content()).toEqual({ ...STORED, title: "Renamed" });
    });

    it("never sends the document state, and copies both parts into a version", async () => {
      const answers = [
        await as("scriptwriter", "POST", "/scripts", { title: "Another" }),
        await as("scriptwriter", "POST", "/scripts/script-a/versions", { label: "Copy" }),
        await as("scriptwriter", "PATCH", "/scripts/script-a", { title: "Renamed" }),
        await as("owner", "POST", "/scripts/script-a/approve", { decision: "changes_requested" }),
        await as("scriptwriter", "GET", "/scripts"),
        await as("scriptwriter", "GET", "/scripts/script-a"),
      ];
      for (const answer of answers) {
        expect(answer.statusCode, answer.body).toBeLessThan(300);
        expect(answer.body).not.toContain("yjsState");
      }
      // The row has more columns since 0027; what each of the six answers holds did not change.
      const SCRIPT = ["allowedUserIds", "approvalStatus", "convertedProjectId", "createdAt", "createdByUserId", "id", "plainText", "projectId", "title", "updatedAt", "visibility", "workspaceId"];
      const VERSION = ["createdAt", "createdByUserId", "id", "label", "plainText", "reason", "scriptId", "versionNumber", "workspaceId"];
      const keys = (value: unknown) => Object.keys(value as object).sort();
      type Body = { script: object; version: object; scripts: object[]; versions: object[] };
      const [made, copied, renamed, reviewed, list, one] = answers.map((answer) => answer.json() as Body);
      for (const body of [made!, renamed!, reviewed!]) expect([keys(body), keys(body.script)]).toEqual([["script"], SCRIPT]);
      expect([keys(copied), keys(copied!.version)]).toEqual([["version"], VERSION]);
      expect(keys(list)).toEqual(["_perm", "scripts"]);
      expect(list!.scripts.length).toBeGreaterThan(0);
      for (const row of list!.scripts) expect(keys(row)).toEqual(SCRIPT);
      expect([keys(one), keys(one!.script)]).toEqual([["_perm", "approvals", "comments", "script", "versions"], SCRIPT]);
      expect(one!.versions.length).toBeGreaterThan(0);
      for (const row of one!.versions) expect(keys(row)).toEqual(VERSION);
      const id = (answers[1]!.json() as { version: { id: string } }).version.id;
      const [version] = await handle.db.select().from(scriptVersions).where(eq(scriptVersions.id, id));
      expect({ yjsState: version!.yjsState, plainText: version!.plainText }).toEqual(STORED);
    });

    it("refuses a restore with 409 until it can go through the live document, and changes nothing", async () => {
      const made = await as("scriptwriter", "POST", "/scripts/script-a/versions", { label: "Before" });
      const { id } = (made.json() as { version: { id: string } }).version;
      const later = { yjsState: "BQYHCA==", plainText: "Written since" };
      await handle.db.update(scripts).set(later).where(eq(scripts.id, "script-a"));
      const res = await as("scriptwriter", "POST", `/scripts/script-a/versions/${id}/restore`);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        code: "RESTORE_UNAVAILABLE",
        message: "Restoring a version is not available yet. The script was not changed.",
      });
      expect(await content()).toEqual({ ...later, title: "Pilot" });
      // Who may ask, and whether the version exists, are still answered first.
      expect((await as("editor", "POST", `/scripts/script-a/versions/${id}/restore`)).statusCode).toBe(403);
      expect((await as("scriptwriter", "POST", "/scripts/script-a/versions/nope/restore")).statusCode).toBe(404);
    });
  });

  it("ignores approvalStatus on a script update, so only approve changes it", async () => {
    const res = await as("scriptwriter", "PATCH", "/scripts/script-a", { approvalStatus: "approved" });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { script: { approvalStatus: string } }).script.approvalStatus).not.toBe("approved");
  });

  it("says what each caller may do", async () => {
    const perm = async (who: Who, url: string) => (await read<{ _perm: Perm }>(who, url))._perm;
    expect((await perm("editor", "/channels")).actions).toContain("send_message");
    expect((await perm("editor", "/channels")).actions).not.toContain("manage_channels");
    expect((await perm("scriptwriter", "/scripts")).actions).toContain("write_script");
    expect((await perm("scriptwriter", "/scripts/script-a")).actions).not.toContain("approve_script");
    expect((await perm("editor", "/guides")).actions).not.toContain("manage_guides");
    expect((await perm("pm", "/library")).actions).toContain("manage_library");
    await lock();
    expect((await perm("owner", "/library")).denied).toMatchObject({ manage_library: "read_only" });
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
        await db.insert(channels).values([
          { id: `dm-${n}`, workspaceId: "a", kind: "dm", name: `Nimbus dm ${n}` },
          { id: `room-${n}`, workspaceId: "a", kind: "project", name: `Nimbus room ${n}`, projectId: id },
        ]);
        await db.insert(channelMembers).values({ id, workspaceId: "a", channelId: `dm-${n}`, userId: userIds.editor });
        await db.insert(projectMemberAssignments).values({ id, workspaceId: "a", projectId: id, memberId: "m-editor" });
        await db.insert(scripts).values({ id, workspaceId: "a", projectId: id, title: `Nimbus ${n}`, visibility: "project" });
        await db.insert(studioGuides).values({ id, workspaceId: "a", title: `Nimbus ${n}` });
        await db.insert(workspaceResources).values({
          id,
          workspaceId: "a",
          title: `Nimbus ${n}`,
          fileName: "a.cube",
          url: "https://x.test/a.cube",
        });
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
      ["editor", "/channels"],
      ["editor", "/scripts"],
      ["editor", "/guides"],
      ["editor", "/library"],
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
    await analyzeTestDatabase();
    const one = await measure();
    await add(1, 50);
    await analyzeTestDatabase();
    const fifty = await measure();
    expect((await read<Hits>("client", "/search?q=Nimbus&limit=50")).videos).toHaveLength(50);
    expect((await read<{ requests: unknown[] }>("owner", "/payouts/summary")).requests).toHaveLength(50);
    for (const count of one) expect(count).toBeGreaterThan(0);
    expect(fifty).toEqual(one);
  }, 120_000);
});
