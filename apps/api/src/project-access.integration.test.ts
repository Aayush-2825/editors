/**
 * B2c: an editor asks to be assigned to a project from a link they were given.
 * The answer is the same whether or not the project exists (no disclosure), and
 * owners and PMs decide.
 */
import {
  and,
  auditLogs,
  eq,
  generateId,
  outboxEvents,
  projectAccessRequests,
  projectMemberAssignments,
  projects,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { inboxOf, runInbox } from "../test/consume.js";
import { handle } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { as, ids, json, startReviewsHarness, stopHarness, type Who } from "../test/reviews-harness.js";

/** Every query any pooled connection sends, so a count includes those inside transactions. */
let queries = 0;
let restore = () => {};

beforeAll(async () => {
  await startReviewsHarness();
  const proto = (handle.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client
    .prototype;
  const original = proto.query;
  proto.query = function (this: unknown, ...args: unknown[]) {
    queries += 1;
    return original.apply(this, args);
  };
  restore = () => {
    proto.query = original;
  };
}, 60_000);
afterAll(async () => {
  restore();
  await stopHarness();
});
beforeEach(async () => {
  await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
  await handle.db.delete(projectAccessRequests);
});

async function newProject(name = "Unreleased film") {
  const id = generateId();
  await handle.db.insert(projects).values({ id, workspaceId: "a", name });
  return id;
}
const ask = (who: Who, projectId: string, body: object = {}) =>
  as(who, "POST", `/projects/${projectId}/access-requests`, body);
const decide = (who: Who, id: string, decision: "approve" | "decline", expectedRowVersion = 0) =>
  as(who, "POST", `/access-requests/${id}/decision`, { decision, expectedRowVersion });
const stored = () => handle.db.select().from(projectAccessRequests);
const auditsFor = async (projectId: string) =>
  (await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, projectId))).map((row) => row.action);
const assignments = (projectId: string, memberId = "m-editor2") =>
  handle.db
    .select()
    .from(projectMemberAssignments)
    .where(and(eq(projectMemberAssignments.projectId, projectId), eq(projectMemberAssignments.memberId, memberId)));

/** editor2 asks for a new project and the pending row comes back. */
async function pending(name?: string) {
  const projectId = await newProject(name);
  const response = await ask("editor2", projectId);
  expect(response.statusCode, response.body).toBe(202);
  const [row] = (await stored()).filter((request) => request.projectId === projectId);
  return { projectId, id: row!.id };
}

describe("asking for access", () => {
  it("answers the same, with the same queries, whatever the project is", async () => {
    const open = await newProject();
    const waiting = (await pending()).projectId;
    const assigned = await newProject();
    await handle.db
      .insert(projectMemberAssignments)
      .values({ id: generateId(), workspaceId: "a", projectId: assigned, memberId: "m-editor2" });
    // The session and membership lookups are warm before anything is counted.
    await ask("editor2", generateId());

    const cases = { open, missing: generateId(), otherWorkspace: "project-b", assigned, alreadyPending: waiting };
    const seen: [string, number, unknown, number][] = [];
    for (const [label, projectId] of Object.entries(cases)) {
      queries = 0;
      const response = await ask("editor2", projectId);
      seen.push([label, response.statusCode, response.json(), queries]);
    }
    expect(seen[0]![3]).toBeGreaterThan(0);
    expect(seen).toEqual(Object.keys(cases).map((label) => [label, 202, { status: "received" }, seen[0]![3]]));
    expect((await stored()).map((row) => row.projectId).sort()).toEqual([open, waiting].sort());
  });

  it("stores one pending request with its audit row and event, and nothing on a repeat", async () => {
    const { projectId, id } = await pending();
    await ask("editor2", projectId, { message: "again" });
    expect(await stored()).toMatchObject([{ id, userId: ids.editor2, status: "pending", message: null, rowVersion: 0 }]);
    expect(await auditsFor(projectId)).toEqual(["project.access_requested"]);
    const events = await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, id));
    expect(events.map((row) => [row.type, row.payload])).toEqual([
      ["project.access_requested", { requestId: id, projectId, userId: ids.editor2 }],
    ]);
  });

  it("accepts a 500-character message and refuses 501", async () => {
    const projectId = await newProject();
    expect((await ask("editor2", projectId, { message: "x".repeat(501) })).statusCode).toBe(400);
    expect(await stored()).toHaveLength(0);
    expect((await ask("editor2", projectId, { message: "x".repeat(500) })).statusCode).toBe(202);
    expect((await stored())[0]!.message).toHaveLength(500);
  });

  it("is for editors only, needs a key, and stops in a read-only workspace", async () => {
    const projectId = await newProject();
    for (const who of ["owner", "pm", "writer", "client"] as const) {
      expect([who, (await ask(who, projectId)).statusCode]).toEqual([who, 403]);
    }
    const noKey = await as("editor2", "POST", `/projects/${projectId}/access-requests`, {}, null);
    expect(noKey.statusCode).toBe(400);
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    expect((await ask("editor2", projectId)).statusCode).toBe(403);
    expect(await stored()).toHaveLength(0);
  });

  it("keeps at most 10 pending per person", async () => {
    for (let i = 0; i < 10; i++) await pending();
    const eleventh = await newProject();
    const response = await ask("editor2", eleventh);
    expect([response.statusCode, response.json()]).toEqual([202, { status: "received" }]);
    expect(await stored()).toHaveLength(10);
    expect(await auditsFor(eleventh)).toEqual([]);
    // Another editor has their own allowance.
    expect((await ask("editor", eleventh)).statusCode).toBe(202);
    expect(await stored()).toHaveLength(11);
  });
});

describe("the list", () => {
  it("shows owners and PMs the pending requests, oldest first", async () => {
    const first = await pending("First");
    const second = await pending("Second");
    const response = await as("pm", "GET", "/access-requests");
    expect(response.statusCode, response.body).toBe(200);
    expect(json(response).requests).toMatchObject([
      { id: first.id, project: { id: first.projectId, name: "First" }, user: { name: "editor2", role: "editor" }, status: "pending", rowVersion: 0, message: null },
      { id: second.id, project: { name: "Second" } },
    ]);
    await decide("pm", first.id, "decline");
    expect(json(await as("owner", "GET", "/access-requests")).requests.map((r: { id: string }) => r.id)).toEqual([second.id]);
    expect(json(await as("owner", "GET", "/access-requests?status=declined")).requests.map((r: { id: string }) => r.id)).toEqual([first.id]);
    for (const who of ["editor", "writer", "client"] as const) {
      expect([who, (await as(who, "GET", "/access-requests")).statusCode]).toEqual([who, 403]);
    }
  });
});

describe("deciding", () => {
  it("approve assigns the editor, who can then open the project", async () => {
    const { projectId, id } = await pending();
    expect((await as("editor2", "GET", `/projects/${projectId}`)).statusCode).toBe(404);
    const response = await decide("pm", id, "approve");
    expect(response.statusCode, response.body).toBe(200);
    expect(json(response).request).toMatchObject({ id, status: "approved", rowVersion: 1 });
    expect((await as("editor2", "GET", `/projects/${projectId}`)).statusCode).toBe(200);
    expect(await assignments(projectId)).toHaveLength(1);
    expect(await auditsFor(projectId)).toEqual(["project.access_requested", "project.member_assigned", "project.access_request_approved"]);
  });

  it("decline gives nothing", async () => {
    const { projectId, id } = await pending();
    const response = await decide("owner", id, "decline");
    expect(response.statusCode, response.body).toBe(200);
    expect(json(response).request).toMatchObject({ status: "declined" });
    expect((await as("editor2", "GET", `/projects/${projectId}`)).statusCode).toBe(404);
    expect(await assignments(projectId)).toHaveLength(0);
    expect(await auditsFor(projectId)).toEqual(["project.access_requested", "project.access_request_declined"]);
  });

  it("is for owners and PMs, against the row version, once", async () => {
    const { id } = await pending();
    for (const who of ["editor", "editor2", "writer", "client"] as const) {
      expect([who, (await decide(who, id, "approve")).statusCode]).toEqual([who, 403]);
    }
    expect((await decide("pm", generateId(), "approve")).statusCode).toBe(404);
    const stale = await decide("pm", id, "approve", 4);
    expect([stale.statusCode, json(stale).code]).toEqual([409, "STALE_RESOURCE"]);
    expect(json(stale).current).toMatchObject({ id, status: "pending", rowVersion: 0 });
    expect((await decide("pm", id, "decline")).statusCode).toBe(200);
    const again = await decide("pm", id, "approve", 1);
    expect([again.statusCode, json(again).code]).toEqual([409, "INVALID_TRANSITION"]);
  });

  it("refuses to assign someone who is no longer an editor", async () => {
    const { projectId, id } = await pending();
    await handle.db.update(workspaceMembers).set({ role: "scriptwriter" }).where(eq(workspaceMembers.id, "m-editor2"));
    try {
      const response = await decide("pm", id, "approve");
      expect([response.statusCode, json(response).code]).toEqual([409, "MEMBER_CHANGED"]);
      expect(await assignments(projectId)).toHaveLength(0);
      expect((await decide("pm", id, "decline")).statusCode).toBe(200);
    } finally {
      await handle.db.update(workspaceMembers).set({ role: "editor" }).where(eq(workspaceMembers.id, "m-editor2"));
    }
  });

  it("tells the project's PMs, then the editor, through the Inbox", async () => {
    const approved = await pending("Northwind spot");
    await runInbox(handle, [approved.id]);
    const forOwner = (await inboxOf(handle, ids.owner, "project_access_requested")).filter((n) => n.targetId === approved.id);
    expect(forOwner).toMatchObject([{ title: "Access requested: Northwind spot", linkUrl: "/projects" }]);
    expect((await inboxOf(handle, ids.editor2)).filter((n) => n.targetId === approved.id)).toEqual([]);
    await decide("pm", approved.id, "approve");
    await runInbox(handle, [approved.id]);
    const granted = (await inboxOf(handle, ids.editor2, "project_access_decided")).filter((n) => n.targetId === approved.id);
    expect(granted).toMatchObject([{ title: "Access granted: Northwind spot", linkUrl: `/projects/${approved.projectId}` }]);

    const declined = await pending("Secret launch");
    await decide("pm", declined.id, "decline");
    await runInbox(handle, [declined.id]);
    const refused = (await inboxOf(handle, ids.editor2, "project_access_decided")).filter((n) => n.targetId === declined.id);
    expect(refused).toMatchObject([{ title: "Access request declined", linkUrl: "/projects" }]);
    // A declined editor may not see the project, so nothing names it.
    expect(JSON.stringify(refused.map((n) => [n.title, n.body]))).not.toContain("Secret");
  });
});

describe("decision races, both orderings", () => {
  const request = (id: string) => ({ table: "project_access_requests", id }) as const;
  const member = { table: "workspace_members", id: "m-editor2" } as const;
  const decisions = async (projectId: string) =>
    (await auditsFor(projectId)).filter((action) => action.startsWith("project.access_request_"));

  it("approve before decline: access, and the decline is stale", async () => {
    const { projectId, id } = await pending();
    const [approve, decline] = await inOrder(request(id), () => decide("pm", id, "approve"), () => decide("owner", id, "decline"));
    expect([approve.statusCode, decline.statusCode], approve.body + decline.body).toEqual([200, 409]);
    expect(json(decline).code).toBe("STALE_RESOURCE");
    expect(await assignments(projectId)).toHaveLength(1);
    expect(await decisions(projectId)).toEqual(["project.access_request_approved"]);
  });

  it("decline before approve: no access, and the approve is stale", async () => {
    const { projectId, id } = await pending();
    const [decline, approve] = await inOrder(request(id), () => decide("owner", id, "decline"), () => decide("pm", id, "approve"));
    expect([decline.statusCode, approve.statusCode], approve.body + decline.body).toEqual([200, 409]);
    expect(json(approve).code).toBe("STALE_RESOURCE");
    expect(await assignments(projectId)).toHaveLength(0);
    expect(await decisions(projectId)).toEqual(["project.access_request_declined"]);
  });

  const approval = (id: string) => () => decide("pm", id, "approve");
  const removal = () => as("owner", "DELETE", "/members/m-editor2");

  it("approve before removal: the removal takes the new assignment with it", async () => {
    const [row] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, "m-editor2"));
    const { projectId, id } = await pending();
    const [approve, removed] = await inOrder(member, approval(id), removal);
    expect([approve.statusCode, removed.statusCode], approve.body + removed.body).toEqual([200, 200]);
    expect(await assignments(projectId)).toHaveLength(0);
    await handle.db.insert(workspaceMembers).values(row!);
  });

  it("removal before approve: nothing is assigned", async () => {
    const [row] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, "m-editor2"));
    const { projectId, id } = await pending();
    const [removed, approve] = await inOrder(member, removal, approval(id));
    expect([removed.statusCode, approve.statusCode], approve.body + removed.body).toEqual([200, 409]);
    expect(json(approve).code).toBe("MEMBER_CHANGED");
    expect(await assignments(projectId)).toHaveLength(0);
    await handle.db.insert(workspaceMembers).values(row!);
  });
});
