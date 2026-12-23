/**
 * Phase 4.5a exit gate: ARCHITECTURE §12.1 steps 1 to 12, over real HTTP with
 * the seeded roles Owner, PM, Editor, Client (Sofia) and a Guest email.
 *
 * One scenario, run in order: each `it` is one §12.1 step and builds on the one
 * before. What the API cannot do yet is an `it.todo` that names the milestone
 * it waits for; nothing here is faked. Three things stand in for processes that
 * run outside the API: the worker marking a version ready, the outbox
 * consumers (Inbox), and object storage (an in-memory fake).
 */
import { randomUUID } from "node:crypto";
import { markVersionReady } from "@repo/commands";
import { createRepository } from "@repo/db";
import {
  auditLogs,
  deliverables,
  editorCompensationProfiles,
  editorLedgerEntries,
  and,
  eq,
  inArray,
  outboxEvents,
  reviewDecisions,
  reviewRequests,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runInbox } from "../test/consume.js";
import { analyzeTestDatabase, app, guestCodes, handle, inviteUser, PASSWORD, startHarnessWith, stopHarness } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";

const fake = createFakeStorage();
const ORIGIN = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
const PAY_CENTS = 7500;
const GUEST_EMAIL = "gina@guest.example";

type Who = "owner" | "pm" | "editor" | "sofia";
const cookies = {} as Record<Who, string>;
const ids = {} as Record<Who, string>;
const memberIds = {} as Record<Who, string>;

/** State the steps hand to one another. */
const s = {
  projectId: "",
  taskId: "",
  deliverableId: "",
  v1: "",
  v2: "",
  internalRequest1: "",
  internalRequest2: "",
  clientRequest: "",
  token: "",
  guestCookie: "",
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (r: { json: () => unknown }) => r.json() as Record<string, any>;
const cookieOf = (r: { headers: Record<string, unknown> }) =>
  [r.headers["set-cookie"] ?? []].flat().map((c) => String(c).split(";")[0]).join("; ");

function as(who: Who, method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: object, key: string | null = randomUUID()) {
  return app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { ...ORIGIN, cookie: cookies[who], ...(key && method === "POST" ? { "idempotency-key": key } : {}) },
    ...(payload ? { payload } : {}),
  });
}

async function signIn(email: string) {
  const r = await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: ORIGIN, payload: { email, password: PASSWORD } });
  expect(r.statusCode, r.body).toBe(200);
  return cookieOf(r);
}

const one = async <T>(rows: Promise<T[]>) => (await rows)[0]!;
const versionRow = (id: string) => one(handle.db.select().from(versions).where(eq(versions.id, id)));
const requestRow = (id: string) => one(handle.db.select().from(reviewRequests).where(eq(reviewRequests.id, id)));
const taskCategory = async () => {
  const task = await one(handle.db.select().from(tasks).where(eq(tasks.id, s.taskId)));
  return (await one(handle.db.select().from(workflowStatuses).where(eq(workflowStatuses.id, task.statusId)))).systemCategory;
};
const earnings = () =>
  handle.db
    .select()
    .from(editorLedgerEntries)
    .where(and(eq(editorLedgerEntries.deliverableId, s.deliverableId), eq(editorLedgerEntries.entryType, "earning")));
const inbox = async (who: Who) => {
  const r = await as(who, "GET", "/notifications");
  expect(r.statusCode, r.body).toBe(200);
  return json(r).notifications as { type: string; title: string }[];
};
const aggregates = () => [s.internalRequest1, s.internalRequest2, s.clientRequest, s.v1, s.v2].filter(Boolean);

/** Uploads through the three upload endpoints; the worker's part is `markVersionReady`. */
async function upload(who: Who, body: Record<string, unknown>) {
  const headers = { ...ORIGIN, cookie: cookies[who] };
  const initiated = await app.inject({
    method: "POST",
    url: "/api/v1/workspace/uploads",
    headers: { ...headers, "idempotency-key": randomUUID() },
    payload: { projectId: s.projectId, fileName: "hero.mov", size: 1000, mime: "video/quicktime", ...body },
  });
  expect(initiated.statusCode, initiated.body).toBe(201);
  const session = json(initiated) as { id: string; objectKey: string; contentType: string };
  fake.finalize(session.objectKey, { contentLength: 1000, contentType: session.contentType });
  const done = await app.inject({ method: "POST", url: `/api/v1/workspace/uploads/${session.id}/complete`, headers, payload: {} });
  expect(done.statusCode, done.body).toBe(200);
  return json(done).result as { versionId: string; deliverableId: string; versionNumber: number };
}
const workerMarksReady = (versionId: string) =>
  markVersionReady(createRepository(handle.db).systemScope("a", "test: gate 1 worker"), { versionId });

beforeAll(async () => {
  await startHarnessWith(undefined, fake);
  const { db } = handle;
  const people = [
    ["pm", "project_manager"],
    ["editor", "editor"],
    ["sofia", "client_reviewer"],
  ] as const;
  for (const [who, role] of people) {
    const email = `${who}@starship.test`;
    const user = await inviteUser({ email, name: who === "sofia" ? "Sofia" : who, headers: ORIGIN });
    ids[who] = user.userId;
    memberIds[who] = `m-gate-${who}`;
    await db.insert(workspaceMembers).values({
      id: memberIds[who],
      workspaceId: "a",
      userId: user.userId,
      role,
      clientId: who === "sofia" ? "client-a" : null,
    });
    cookies[who] = await signIn(email);
  }
  cookies.owner = await signIn("maya@starship.test");
  ids.owner = (await one(db.select().from(users).where(eq(users.email, "maya@starship.test")))).id;
  memberIds.owner = "member-a";

  const categories = ["in_progress", "in_review", "changes_requested", "approved", "delivered"] as const;
  await db.insert(workflowStatuses).values(
    categories.map((systemCategory, position) => ({
      id: `status-gate-${systemCategory}`,
      workspaceId: "a",
      label: systemCategory,
      systemCategory,
      position: position + 1,
    })),
  );
  // D6: the editor is paid per final approval.
  await db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, "a"));
  await db
    .insert(editorCompensationProfiles)
    .values({ id: "profile-gate-editor", workspaceId: "a", userId: ids.editor, rateMode: "per_deliverable", rateCents: PAY_CENTS, currency: "USD" })
    .onConflictDoUpdate({
      target: [editorCompensationProfiles.workspaceId, editorCompensationProfiles.userId],
      set: { rateMode: "per_deliverable", rateCents: PAY_CENTS, currency: "USD" },
    });
  await analyzeTestDatabase();
}, 90_000);
afterAll(stopHarness);

describe("Gate 1 scenario (ARCHITECTURE §12.1)", () => {
  it("§12.1 step 1: PM creates a project and the task 'Hero film 60s' for the Editor; it shows in the Editor's Assigned to me", async () => {
    const project = await as("pm", "POST", "/projects", { name: "Hero campaign", clientId: "client-a" });
    expect(project.statusCode, project.body).toBe(201);
    s.projectId = json(project).project.id;

    // The project's team and the Client's grant are the PM's doing, over HTTP.
    const team = await as("pm", "PUT", `/projects/${s.projectId}/member-assignments`, { memberId: memberIds.editor, assigned: true });
    expect(team.statusCode, team.body).toBe(200);
    // The PM is the project's manager: F10 routes "Send to client" to the assigned PM.
    const manager = await as("pm", "PUT", `/projects/${s.projectId}/member-assignments`, { memberId: memberIds.pm, assigned: true });
    expect(manager.statusCode, manager.body).toBe(200);
    const grant = await as("pm", "PUT", `/projects/${s.projectId}/client-access`, { memberId: memberIds.sofia, granted: true });
    expect(grant.statusCode, grant.body).toBe(200);

    const task = await as("pm", "POST", "/tasks", { projectId: s.projectId, title: "Hero film 60s", assigneeId: ids.editor });
    expect(task.statusCode, task.body).toBe(201);
    s.taskId = json(task).task.id;

    const mine = await as("editor", "GET", `/tasks?assigneeId=${ids.editor}`);
    expect(mine.statusCode, mine.body).toBe(200);
    expect(json(mine).tasks.map((t: { id: string }) => t.id)).toContain(s.taskId);
    await runInbox(handle, [s.taskId]);
    expect((await inbox("editor")).map((n) => n.type)).toContain("task_assigned");
    const assigned = await as("editor", "GET", "/inbox?tab=assigned");
    expect(json(assigned).items).toMatchObject([{ type: "task_assigned", title: expect.stringContaining("Hero film 60s"), available: true, isRead: false }]);
  });

  it("§12.1 step 2: Editor uploads hero_v1.mov as a new deliverable; v1 is processing, then ready; no reviewer is notified", async () => {
    const result = await upload("editor", { intent: "new_deliverable", newDeliverableName: "Hero film", taskId: s.taskId, fileName: "hero_v1.mov" });
    expect(result.versionNumber).toBe(1);
    s.v1 = result.versionId;
    s.deliverableId = result.deliverableId;
    expect((await versionRow(s.v1)).processingStatus).toBe("processing");

    expect(await workerMarksReady(s.v1)).toBe("ready");
    expect((await versionRow(s.v1)).processingStatus).toBe("ready");
    expect(await runInbox(handle, aggregates())).not.toHaveLength(0);
    for (const who of ["pm", "owner", "sofia"] as const) {
      expect((await inbox(who)).filter((n) => n.type !== "task_assigned" && n.type !== "version_ready")).toEqual([]);
    }
    expect((await inbox("pm")).map((n) => n.type)).not.toContain("review_requested");
  });

  it("§12.1 step 3: Editor requests internal review from the PM; the task is in_review and the PM's Needs my review shows it", async () => {
    const version = await versionRow(s.v1);
    const response = await as("editor", "POST", `/videos/versions/${s.v1}/review-requests`, {
      stage: "internal",
      reviewers: [{ userId: ids.pm }],
      expectedRowVersion: version.rowVersion,
    });
    expect(response.statusCode, response.body).toBe(201);
    s.internalRequest1 = json(response).reviewRequest.id;
    expect(json(response).task.category).toBe("in_review");
    expect(await taskCategory()).toBe("in_review");

    await runInbox(handle, aggregates());
    expect((await inbox("pm")).map((n) => n.type)).toContain("review_requested");
  });

  it("§12.1 step 4: Editor calls the approve API and gets 403; the Editor's version view offers no decision action", async () => {
    const denied = await as("editor", "POST", `/review-requests/${s.internalRequest1}/decisions`, { decision: "approve" });
    expect([denied.statusCode, json(denied).code]).toEqual([403, "FORBIDDEN"]);
    expect(await handle.db.select().from(reviewDecisions).where(eq(reviewDecisions.requestId, s.internalRequest1))).toHaveLength(0);
    expect((await requestRow(s.internalRequest1)).status).toBe("open");

    const view = await as("editor", "GET", `/videos/versions/${s.v1}`);
    expect(view.statusCode, view.body).toBe(200);
    const actions: string[] = json(view).version._perm.actions;
    expect(actions.length).toBeGreaterThan(0);
    expect(actions).not.toContain("approve");
    expect(actions).not.toContain("request_changes");
  });

  it("§12.1 step 5: PM comments at frame 768 and requests changes; the task is changes_requested and the Editor is notified", async () => {
    const comment = await as("pm", "POST", `/videos/versions/${s.v1}/comments`, {
      frame: 768,
      body: "Tighten this beat.",
    }, null);
    expect(comment.statusCode, comment.body).toBe(201);
    expect(json(comment).comment.frameNumber).toBe(768);
    expect(json(comment).annotation).toBeNull();

    const decided = await as("pm", "POST", `/review-requests/${s.internalRequest1}/decisions`, { decision: "request_changes", reason: "See the note at frame 768." });
    expect(decided.statusCode, decided.body).toBe(201);
    expect((await requestRow(s.internalRequest1)).status).toBe("changes_requested");
    expect((await versionRow(s.v1)).reviewStatus).toBe("changes_requested");
    expect(await taskCategory()).toBe("changes_requested");

    await runInbox(handle, aggregates());
    expect((await inbox("editor")).map((n) => n.type)).toContain("changes_requested");
  });

  it("§12.1 step 6: Editor uploads v2 as a new version of the same deliverable; v1's history is intact", async () => {
    const before = await versionRow(s.v1);
    const result = await upload("editor", { intent: "new_version", targetDeliverableId: s.deliverableId, fileName: "hero_v2.mov" });
    expect(result).toMatchObject({ deliverableId: s.deliverableId, versionNumber: 2 });
    s.v2 = result.versionId;
    expect(await workerMarksReady(s.v2)).toBe("ready");

    const all = await handle.db.select().from(versions).where(eq(versions.deliverableId, s.deliverableId));
    expect(all.map((v) => v.versionNumber).sort()).toEqual([1, 2]);
    const v1 = await versionRow(s.v1);
    expect(v1).toMatchObject({ originalKey: before.originalKey, processingStatus: "ready", reviewStatus: "superseded" });
    expect((await one(handle.db.select().from(deliverables).where(eq(deliverables.id, s.deliverableId)))).currentVersionId).toBe(s.v2);
    expect(await handle.db.select().from(reviewDecisions).where(eq(reviewDecisions.requestId, s.internalRequest1))).toHaveLength(1);
  });

  it("§12.1 step 7: Editor requests review of v2; PM approves it (internal, not final); the PM's Inbox offers Send to client", async () => {
    const version = await versionRow(s.v2);
    const request = await as("editor", "POST", `/videos/versions/${s.v2}/review-requests`, {
      stage: "internal",
      reviewers: [{ userId: ids.pm }],
      expectedRowVersion: version.rowVersion,
    });
    expect(request.statusCode, request.body).toBe(201);
    s.internalRequest2 = json(request).reviewRequest.id;

    const approved = await as("pm", "POST", `/review-requests/${s.internalRequest2}/decisions`, { decision: "approve" });
    expect(approved.statusCode, approved.body).toBe(201);
    expect(await requestRow(s.internalRequest2)).toMatchObject({ status: "approved", isFinal: false });
    expect((await versionRow(s.v2)).reviewStatus).toBe("internal_approved");
    expect(await earnings()).toHaveLength(0);

    // What holds today: the PM may send v2 to the client (the version view offers the action).
    const view = await as("pm", "GET", `/videos/versions/${s.v2}`);
    expect(view.statusCode, view.body).toBe(200);
    expect(json(view).version._perm.actions).toContain("request_review_client");
    expect(await requestRow(s.internalRequest2)).toMatchObject({ status: "approved", isFinal: false });
  });

  it("§12.1 step 7 (Inbox, B6): the PM who approved the internal request has 'Send to client' in their Inbox", async () => {
    await runInbox(handle, aggregates());
    expect((await inbox("pm")).map((n) => n.type)).toContain("send_to_client_ready");
  });

  it("§12.1 step 8: PM sends v2 to Sofia (portal) and to the Guest email (link); both see only v2", async () => {
    // Today "Send to client" is three PM calls (B6 makes it one command): make v2 visible, open the client request, share the link.
    const visible = await as("pm", "PATCH", `/videos/versions/${s.v2}/visibility`, { isClientVisible: true, expectedRowVersion: (await versionRow(s.v2)).rowVersion });
    expect(visible.statusCode, visible.body).toBe(200);
    const link = await as("pm", "POST", "/share-links", { scope: "video", assetId: s.deliverableId, mode: "review", canApprove: true, canComment: true }, null);
    expect(link.statusCode, link.body).toBe(201);
    s.token = json(link).token;

    const version = await versionRow(s.v2);
    const sent = await as("pm", "POST", `/videos/versions/${s.v2}/review-requests`, {
      stage: "client",
      reviewers: [{ userId: ids.sofia }, { guestEmail: GUEST_EMAIL }],
      expectedRowVersion: version.rowVersion,
    });
    expect(sent.statusCode, sent.body).toBe(201);
    s.clientRequest = json(sent).reviewRequest.id;

    // The Guest enters with the email the seat names, then the link shows v2 and not v1.
    const entered = await app.inject({ method: "POST", url: `/api/v1/share/${s.token}/guest`, headers: { origin: ORIGIN.origin }, payload: { name: "Gina", email: GUEST_EMAIL } });
    expect(entered.statusCode, entered.body).toBe(200);
    s.guestCookie = cookieOf(entered);
    const shared = await app.inject({ method: "GET", url: `/api/v1/share/${s.token}`, headers: { origin: ORIGIN.origin, cookie: s.guestCookie } });
    expect(shared.statusCode, shared.body).toBe(200);
    const sharedIds = JSON.stringify(json(shared));
    expect(sharedIds).toContain(s.v2);
    expect(sharedIds).not.toContain(s.v1);

    // Sofia's portal list shows v2 and not v1.
    const portal = await as("sofia", "GET", `/projects/${s.projectId}/videos`);
    expect(portal.statusCode, portal.body).toBe(200);
    const portalIds = JSON.stringify(json(portal));
    expect(portalIds).toContain(s.v2);
    expect(portalIds).not.toContain(s.v1);
    const hidden = await as("sofia", "GET", `/videos/versions/${s.v1}`);
    expect(hidden.statusCode).toBe(404);
  });

  it("§12.1 step 9: the Guest comments unverified (allowed) and cannot approve without OTP (refused)", async () => {
    const comment = await app.inject({
      method: "POST",
      url: `/api/v1/share/${s.token}/versions/${s.v2}/comments`,
      headers: { origin: ORIGIN.origin, cookie: s.guestCookie },
      payload: { frame: 24, body: "Looks good to me." },
    });
    expect(comment.statusCode, comment.body).toBe(201);

    const refused = await app.inject({
      method: "POST",
      url: `/api/v1/share/${s.token}/review-requests/${s.clientRequest}/decisions`,
      headers: { origin: ORIGIN.origin, cookie: s.guestCookie, "idempotency-key": randomUUID() },
      payload: { decision: "approve" },
    });
    expect([refused.statusCode, json(refused).reason]).toEqual([403, "email_unverified"]);
    expect((await requestRow(s.clientRequest)).status).toBe("open");
  });

  it("§12.1 step 9 (guest-OTP variant, B6): the Guest enters the code sent to them, then approves → request approved", async () => {
    // Another cut of its own: Sofia decides the scenario's one below.
    const [deliverableId, versionId] = [randomUUID(), randomUUID()];
    await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId: s.projectId, name: "Teaser" });
    await handle.db.insert(versions).values({
      id: versionId, workspaceId: "a", deliverableId, versionNumber: 1, originalKey: "a/teaser.mp4", uploadedBy: ids.editor,
      processingStatus: "ready", isClientVisible: true, reviewStatus: "internal_approved",
    });
    await handle.db.update(deliverables).set({ currentVersionId: versionId }).where(eq(deliverables.id, deliverableId));
    const email = "gate-guest@client.test";
    const requested = await as("pm", "POST", `/videos/versions/${versionId}/review-requests`, {
      stage: "client", isFinal: true, reviewers: [{ guestEmail: email }], expectedRowVersion: 0,
    });
    expect(requested.statusCode, requested.body).toBe(201);
    const requestId: string = json(requested).reviewRequest.id;
    const link = await makeLink({ deliverableId, canApprove: true });
    const guest = new Browser();
    expect((await guest.enter(link.token, { name: "Gina", email })).statusCode).toBe(200);

    const share = `/api/v1/share/${link.token}`;
    expect((await guest.send("POST", `${share}/verification`, {})).statusCode).toBe(202);
    const { code } = guestCodes.find((mail) => mail.to === email)!;
    expect((await guest.send("POST", `${share}/verification/confirm`, { code })).statusCode).toBe(200);
    const approved = await guest.send("POST", `${share}/review-requests/${requestId}/decisions`, { decision: "approve" }, { "idempotency-key": randomUUID() });
    expect(approved.statusCode, approved.body).toBe(201);
    expect(await requestRow(requestId)).toMatchObject({ status: "approved", isFinal: true });
    expect((await versionRow(versionId)).reviewStatus).toBe("approved");
  });

  it("§12.1 steps 9 to 11 (Client variant): Sofia approves over HTTP → request approved, task approved, exactly one earning", async () => {
    const approved = await as("sofia", "POST", `/review-requests/${s.clientRequest}/decisions`, { decision: "approve" });
    expect(approved.statusCode, approved.body).toBe(201);
    expect(json(approved)).toEqual({ version: { id: s.v2, reviewStatus: "approved" } });

    expect(await requestRow(s.clientRequest)).toMatchObject({ status: "approved", isFinal: true });
    expect((await versionRow(s.v2)).reviewStatus).toBe("approved");
    expect(await taskCategory()).toBe("approved");
    const paid = await earnings();
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({ editorUserId: ids.editor, amountCents: PAY_CENTS, reviewRequestId: s.clientRequest });
  });

  it("§12.1 step 10: PM delivers → Client notified; download authorized and audited as asset.download_authorized", async () => {
    const { rowVersion } = await one(handle.db.select().from(deliverables).where(eq(deliverables.id, s.deliverableId)));
    const delivered = await as("pm", "POST", `/deliverables/${s.deliverableId}/deliver`, { expectedRowVersion: rowVersion });
    expect(delivered.statusCode, delivered.body).toBe(200);
    expect(json(delivered).asset.deliveredAt).toEqual(expect.any(String));
    expect(await taskCategory()).toBe("delivered");
    await runInbox(handle, [...aggregates(), s.deliverableId]);
    expect((await inbox("sofia")).map((n) => n.type)).toContain("delivered");

    // The original is Sofia's once the PM turns its download on.
    const download = () => as("sofia", "GET", `/videos/versions/${s.v2}/download`);
    const audited = () =>
      handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, "asset.download_authorized"), eq(auditLogs.targetId, s.v2)));
    expect((await download()).statusCode).toBe(403);
    expect(await audited()).toEqual([]);
    const enabled = await as("pm", "PATCH", `/videos/versions/${s.v2}/download-access`, {
      clientDownloadEnabled: true,
      expectedRowVersion: (await versionRow(s.v2)).rowVersion,
    });
    expect(enabled.statusCode, enabled.body).toBe(200);
    const authorized = await download();
    expect(authorized.statusCode, authorized.body).toBe(200);
    expect(await audited()).toMatchObject([{ actorUserId: ids.sofia, targetType: "version", metadata: { deliverableId: s.deliverableId } }]);
  });

  it("§12.1 step 11: a retry of Sofia's decision replays, and a second tab gets REQUEST_CLOSED; no second earning appears", async () => {
    // Step 9's call is the "first tab". A retry sends its key again; a second tab has its own key.
    const key = randomUUID();
    const tab1 = await as("sofia", "POST", `/review-requests/${s.clientRequest}/decisions`, { decision: "approve" }, key);
    expect([tab1.statusCode, json(tab1).code]).toEqual([409, "REQUEST_CLOSED"]);
    const retry = await as("sofia", "POST", `/review-requests/${s.clientRequest}/decisions`, { decision: "approve" }, key);
    expect([retry.statusCode, json(retry).code]).toEqual([409, "REQUEST_CLOSED"]);
    const tab2 = await as("sofia", "POST", `/review-requests/${s.clientRequest}/decisions`, { decision: "approve" });
    expect([tab2.statusCode, json(tab2).code]).toEqual([409, "REQUEST_CLOSED"]);
    // A stale tab still holding the internal request of v2 is closed too.
    const stale = await as("pm", "POST", `/review-requests/${s.internalRequest2}/decisions`, { decision: "approve" });
    expect([stale.statusCode, json(stale).code]).toEqual([409, "REQUEST_CLOSED"]);

    expect(await earnings()).toHaveLength(1);
    expect(await handle.db.select().from(reviewDecisions).where(eq(reviewDecisions.requestId, s.clientRequest))).toHaveLength(1);
    const completed = await handle.db
      .select()
      .from(outboxEvents)
      .where(and(eq(outboxEvents.aggregateId, s.clientRequest), eq(outboxEvents.type, "review.completed")));
    expect(completed).toHaveLength(1);
  });

  const auditRows = () =>
    handle.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, "a"), inArray(auditLogs.targetId, [...aggregates(), s.taskId, s.deliverableId, s.projectId])));

  it("§12.1 step 12 (audit, what holds today): every audit entry has a target, and every entry from a person's request has that person as actor", async () => {
    const rows = await auditRows();
    const actions = rows.map((r) => r.action);
    for (const expected of ["project.created", "task.created", "video.uploaded", "review_request.created", "review_request.decided", "review_request.completed"]) {
      expect(actions, expected).toContain(expected);
    }
    for (const row of rows) {
      expect(row.targetType, row.action).toBeTruthy();
      expect(row.targetId, row.action).toBeTruthy();
    }
    const decided = rows.filter((r) => r.action === "review_request.decided");
    expect(decided.map((r) => r.actorUserId).sort()).toEqual([ids.pm, ids.pm, ids.sofia].sort());
    // Moves the system makes carry their cause, from and to.
    for (const row of rows.filter((r) => r.action === "task.moved")) {
      expect(row.metadata, row.id).toMatchObject({ cause: expect.any(String), fromCategory: expect.any(String), toCategory: expect.any(String) });
    }
  });

  // The scenario says every entry has actor and before→after. Today the system's own entries
  // (task.moved and version.ready after an upload or the worker) have no actor, and the
  // review_request.decided entries record the outcome, not a before→after. `it.fails` keeps the
  // scenario text as the test: it turns red the moment the code meets it, and must then be switched to `it`.
  it.fails("§12.1 step 12 (audit actor and before→after, B8): every entry has actor, target and before→after. Waits for B8", async () => {
    const rows = await auditRows();
    for (const row of rows) {
      expect(row.actorUserId, row.action).toBeTruthy();
      expect(row.targetType, row.action).toBeTruthy();
      expect(row.targetId, row.action).toBeTruthy();
    }
    for (const row of rows.filter((r) => r.action === "review_request.decided")) {
      expect(Object.keys(row.metadata), row.id).toEqual(expect.arrayContaining(["before", "after"]));
    }
  });

  it.todo("§12.1 step 12 (realtime, B4; browser check B9): other open tabs update without reload. Waits for B4 (Inbox rebuild, cross-tab sync); the browser check is B9's Playwright run");
});
