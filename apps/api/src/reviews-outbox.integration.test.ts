/**
 * A8: outbox events, D6 earnings, audit completeness (§6.1) and the payable-editor route.
 */
import { randomUUID } from "node:crypto";
import { markVersionReady } from "@repo/commands";
import { createRepository } from "@repo/db";
import {
  and,
  auditLogs,
  deliverables,
  editorCompensationProfiles,
  editorLedgerEntries,
  eq,
  generateId,
  outboxEvents,
  reviewRequestReviewers,
  tasks,
  users,
  versions,
  workspaceMembers,
  workspaces,
  writtenByTransaction,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, handle } from "../test/fixtures.js";
import {
  as,
  decide,
  decisionsOf,
  deliverableRow,
  ids,
  json,
  open,
  requestRow,
  startReviewsHarness,
  stopHarness,
  world,
  type Who,
} from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);

describe("A8: outbox events and D6 earnings", () => {
  const PAY = 4200;
  beforeAll(async () => {
    await handle.db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, "a"));
    await handle.db
      .insert(editorCompensationProfiles)
      .values({ id: "profile-a8-editor", workspaceId: "a", userId: ids.editor, rateMode: "per_deliverable", rateCents: PAY, currency: "USD" })
      .onConflictDoUpdate({
        target: [editorCompensationProfiles.workspaceId, editorCompensationProfiles.userId],
        set: { rateMode: "per_deliverable", rateCents: PAY, currency: "USD" },
      });
    await analyzeTestDatabase();
  });

  /** A ready version whose deliverable pays the editor. */
  async function payable(payee: string | null = ids.editor) {
    const w = await world();
    await handle.db.update(deliverables).set({ payableEditorId: payee }).where(eq(deliverables.id, w.deliverableId));
    return w;
  }
  const eventsOf = (aggregateId: string) =>
    handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, aggregateId)).orderBy(outboxEvents.id);
  const earningsOf = (deliverableId: string) =>
    handle.db
      .select()
      .from(editorLedgerEntries)
      .where(and(eq(editorLedgerEntries.deliverableId, deliverableId), eq(editorLedgerEntries.entryType, "earning")));

  it("request review writes review.requested in the same transaction, with the request's seats", async () => {
    const w = await payable();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    const events = await eventsOf(requestId);
    expect(events.map((e) => e.type)).toEqual(["review.requested"]);
    const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    expect(events[0]).toMatchObject({
      workspaceId: "a",
      aggregateType: "review_request",
      aggregateSeq: 0,
      status: "pending",
      actor: { kind: "member", id: ids.editor },
      payload: { requestId, versionId: w.versionId, stage: "internal", rule: "any", isFinal: false, seatIds: seats.map((x) => x.id) },
    });
  });

  it("decide writes review.decided then review.completed, at the request's new event_seq", async () => {
    const w = await payable();
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    const request = await requestRow(requestId);
    const events = await eventsOf(requestId);
    expect(events.map((e) => [e.type, e.aggregateSeq])).toEqual([
      ["review.requested", 0],
      ["review.decided", request.eventSeq],
      ["review.completed", request.eventSeq],
    ]);
    expect(events[1]!.payload).toMatchObject({ decision: "approve", outcome: "approved", decidedBy: { kind: "member", id: ids.pm2 } });
    expect(events[2]!.payload).toMatchObject({ outcome: "approved", isFinal: true, cause: "decision", earning: { status: "accrued" } });
  });

  it("a retried final decision creates one earning (§12.1 step 11)", async () => {
    const w = await payable();
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    const key = randomUUID();
    const first = await decide("pm2", requestId, { decision: "approve" }, key);
    const replay = await decide("pm2", requestId, { decision: "approve" }, key);
    const fresh = await decide("pm2", requestId);
    expect([first.statusCode, replay.statusCode, fresh.statusCode]).toEqual([201, 201, 409]);
    const earnings = await earningsOf(w.deliverableId);
    expect(earnings).toHaveLength(1);
    expect(earnings[0]).toMatchObject({ editorUserId: ids.editor, amountCents: PAY, reviewRequestId: requestId, createdById: ids.pm2 });
    expect((await eventsOf(requestId)).filter((e) => e.type === "review.completed")).toHaveLength(1);
  });

  it("a final approval of a newer version does not pay again", async () => {
    const w = await payable();
    const first = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", first)).statusCode).toBe(201);
    const v2 = generateId();
    await handle.db.insert(versions).values({
      id: v2, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4",
      uploadedBy: ids.editor, processingStatus: "processing",
    });
    const repo = createRepository(handle.db).systemScope("a", "test: v2 ready");
    expect(await markVersionReady(repo, { versionId: v2 })).toBe("ready");
    expect((await eventsOf(v2)).map((e) => e.type)).toEqual(["version.ready"]);

    const second = await open({ versionId: v2 }, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", second)).statusCode).toBe(201);
    expect((await requestRow(second)).status).toBe("approved");
    expect(await earningsOf(w.deliverableId)).toHaveLength(1);
    const completed = (await eventsOf(second)).find((e) => e.type === "review.completed")!;
    expect(completed.payload).toMatchObject({ earning: { status: "already_paid", payeeUserId: ids.editor } });
  });

  it("two final approvals of the same deliverable racing pay once", async () => {
    const w = await payable();
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }, { userId: ids.owner }] });
    const results = await Promise.all([decide("pm2", requestId), decide("owner", requestId)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await earningsOf(w.deliverableId)).toHaveLength(1);
  });

  it("an ALL request completed by a seat going ineligible accrues the earning when final", async () => {
    const w = await payable();
    const requestId = await open(w, "pm", { rule: "all", isFinal: true, reviewers: [{ userId: ids.owner }, { userId: ids.leaver }] });
    expect((await decide("owner", requestId)).statusCode).toBe(201);
    expect((await requestRow(requestId)).status).toBe("open");
    expect(await earningsOf(w.deliverableId)).toHaveLength(0);

    const removed = await as("owner", "DELETE", "/members/m-leaver");
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await requestRow(requestId)).status).toBe("approved");
    const earnings = await earningsOf(w.deliverableId);
    expect(earnings).toHaveLength(1);
    expect(earnings[0]).toMatchObject({ editorUserId: ids.editor, createdById: ids.owner });
    const completed = (await eventsOf(requestId)).find((e) => e.type === "review.completed")!;
    expect(completed.payload).toMatchObject({ cause: "seat_ineligible", earning: { status: "accrued" } });
  });

  it("no payee at final approval: no earning, and review.completed says no_payee", async () => {
    const w = await payable(null);
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    expect(await earningsOf(w.deliverableId)).toHaveLength(0);
    const completed = (await eventsOf(requestId)).find((e) => e.type === "review.completed")!;
    expect(completed.payload).toMatchObject({ earning: { status: "no_payee", payeeUserId: null } });
  });

  describe("§6.1: what commits in one transaction (audit completeness)", () => {
    const xmins = async (table: string, ids: readonly (string | bigint)[]) => {
      expect(ids.length).toBeGreaterThan(0);
      const found = await writtenByTransaction(handle.db, table, ids);
      expect(found).toHaveLength(ids.length);
      return found;
    };
    const auditIds = async (targetId: string, actions: readonly string[]) => {
      const rows = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, targetId));
      const picked = rows.filter((row) => actions.includes(row.action));
      expect(picked.map((row) => row.action).sort()).toEqual([...actions].sort());
      return picked.map((row) => row.id);
    };

    it("request review: request, seats, version, audit and review.requested", async () => {
      const w = await payable();
      const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
      const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
      const events = await eventsOf(requestId);
      const all = [
        ...(await xmins("review_requests", [requestId])),
        ...(await xmins("review_request_reviewers", seats.map((seat) => seat.id))),
        ...(await xmins("versions", [w.versionId])),
        ...(await xmins("audit_logs", await auditIds(requestId, ["review_request.created"]))),
        ...(await xmins("outbox_events", events.map((event) => event.id))),
      ];
      expect(new Set(all).size).toBe(1);
    });

    it("final approval: decision, request, version, deliverable, ledger earning, audit rows and events", async () => {
      const w = await payable();
      const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
      expect((await decide("pm2", requestId)).statusCode).toBe(201);
      const [earning] = await earningsOf(w.deliverableId);
      const decisions = await decisionsOf(requestId);
      const events = (await eventsOf(requestId)).filter((event) => event.type !== "review.requested");
      expect(events.map((event) => event.type)).toEqual(["review.decided", "review.completed"]);
      const all = [
        ...(await xmins("review_decisions", decisions.map((d) => d.id))),
        ...(await xmins("review_requests", [requestId])),
        ...(await xmins("versions", [w.versionId])),
        ...(await xmins("deliverables", [w.deliverableId])),
        ...(await xmins("editor_ledger_entries", [earning!.id])),
        ...(await xmins("audit_logs", await auditIds(requestId, ["review_request.decided", "review_request.completed"]))),
        ...(await xmins("audit_logs", await auditIds(earning!.id, ["ledger.earning_accrued"]))),
        ...(await xmins("outbox_events", events.map((event) => event.id))),
      ];
      expect(new Set(all).size).toBe(1);
    });
  });

  describe("PUT /deliverables/:deliverableId/payable-editor", () => {
    const put = (who: Who, deliverableId: string, body: object) =>
      as(who, "PUT", `/deliverables/${deliverableId}/payable-editor`, body);

    it("is for the owner and PMs only: the assigned editor and the client who sees it 403, a writer outside the project 404", async () => {
      const w = await payable(null);
      const { rowVersion } = await deliverableRow(w.deliverableId);
      for (const [who, status] of [["editor", 403], ["writer", 404], ["client", 403]] as const) {
        const response = await put(who, w.deliverableId, { userId: ids.editor, expectedRowVersion: rowVersion });
        expect(response.statusCode, `${who} ${response.body}`).toBe(status);
      }
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBeNull();
    });

    it("sets the payee, audits it and writes deliverable.payable_editor_changed", async () => {
      const w = await payable(null);
      const before = await deliverableRow(w.deliverableId);
      const response = await put("pm", w.deliverableId, { userId: ids.editor, expectedRowVersion: before.rowVersion });
      expect(response.statusCode, response.body).toBe(200);
      expect(json(response)).toEqual({
        deliverable: { id: w.deliverableId, payableEditorId: ids.editor, rowVersion: before.rowVersion + 1 },
        earning: null,
      });
      const audit = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, w.deliverableId));
      expect(audit.map((row) => row.action)).toContain("deliverable.payable_editor_changed");
      const [event] = (await eventsOf(w.deliverableId)).filter((e) => e.type === "deliverable.payable_editor_changed");
      expect(event!.payload).toMatchObject({ from: null, to: ids.editor, earning: null });
    });

    it("needs a payee who can see the deliverable: assigned to the project or to its task (Q1)", async () => {
      // editor2 is an editor of the workspace, but neither on project-a nor on this task.
      const w = await payable(null);
      const unassigned = await put("pm", w.deliverableId, {
        userId: ids.editor2,
        expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion,
      });
      expect([unassigned.statusCode, json(unassigned).code]).toEqual([422, "PAYEE_NOT_EDITOR"]);
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBeNull();

      // Assigned to the deliverable's task, they can see it.
      await handle.db.update(tasks).set({ assigneeId: ids.editor2 }).where(eq(tasks.id, w.taskId));
      const tasked = await put("pm", w.deliverableId, {
        userId: ids.editor2,
        expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion,
      });
      expect(tasked.statusCode, tasked.body).toBe(200);
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBe(ids.editor2);
    });

    it("refuses a payee who is not an editor (422) and a stale copy (409 STALE_RESOURCE)", async () => {
      const w = await payable(null);
      const { rowVersion } = await deliverableRow(w.deliverableId);
      const writer = await put("pm", w.deliverableId, { userId: ids.writer, expectedRowVersion: rowVersion });
      expect([writer.statusCode, json(writer).code]).toEqual([422, "PAYEE_NOT_EDITOR"]);
      const stranger = await put("pm", w.deliverableId, { userId: randomUUID(), expectedRowVersion: rowVersion });
      expect([stranger.statusCode, json(stranger).code]).toEqual([422, "PAYEE_NOT_EDITOR"]);
      const stale = await put("pm", w.deliverableId, { userId: ids.editor, expectedRowVersion: rowVersion + 5 });
      expect([stale.statusCode, json(stale).code]).toEqual([409, "STALE_RESOURCE"]);
    });

    it("is refused while the workspace is read_only (403), and changes nothing", async () => {
      const w = await payable(null);
      await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
      try {
        const response = await put("owner", w.deliverableId, {
          userId: ids.editor,
          expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion,
        });
        expect(response.statusCode, response.body).toBe(403);
      } finally {
        await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
      }
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBeNull();
      expect((await eventsOf(w.deliverableId)).filter((e) => e.type === "deliverable.payable_editor_changed")).toHaveLength(0);
    });

    it("clears the payee with userId: null", async () => {
      const w = await payable(ids.editor);
      const before = await deliverableRow(w.deliverableId);
      const response = await put("pm", w.deliverableId, { userId: null, expectedRowVersion: before.rowVersion });
      expect(response.statusCode, response.body).toBe(200);
      expect(json(response)).toEqual({
        deliverable: { id: w.deliverableId, payableEditorId: null, rowVersion: before.rowVersion + 1 },
        earning: null,
      });
      const [event] = (await eventsOf(w.deliverableId)).filter((e) => e.type === "deliverable.payable_editor_changed");
      expect(event!.payload).toMatchObject({ from: ids.editor, to: null, earning: null });
    });

    it("refuses an editor of another workspace (422), even one who exists and is an editor there", async () => {
      const w = await payable(null);
      const outsider = generateId();
      await handle.db.insert(users).values({ id: outsider, name: "Bea", email: `bea-${outsider}@b.test`, emailVerified: true });
      await handle.db.insert(workspaceMembers).values({ id: `m-b-${outsider}`, workspaceId: "b", userId: outsider, role: "editor" });
      const response = await put("owner", w.deliverableId, {
        userId: outsider,
        expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion,
      });
      expect([response.statusCode, json(response).code]).toEqual([422, "PAYEE_NOT_EDITOR"]);
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBeNull();
    });

    it("racing a final approval pays exactly once, whichever commits first", async () => {
      for (let round = 0; round < 3; round++) {
        const w = await payable(null);
        const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
        const rowVersion = (await deliverableRow(w.deliverableId)).rowVersion;
        const [set, decided] = await Promise.all([
          put("owner", w.deliverableId, { userId: ids.editor, expectedRowVersion: rowVersion }),
          decide("pm2", requestId),
        ]);
        expect(decided.statusCode, decided.body).toBe(201);
        if (set.statusCode !== 200) {
          // The approval committed first and moved the deliverable: the client retries with the fresh copy.
          expect([set.statusCode, json(set).code]).toEqual([409, "STALE_RESOURCE"]);
          const retried = await put("owner", w.deliverableId, {
            userId: ids.editor,
            expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion,
          });
          expect(retried.statusCode, retried.body).toBe(200);
          expect(json(retried).earning).toMatchObject({ status: "accrued" });
        }
        const earnings = await earningsOf(w.deliverableId);
        expect(earnings).toHaveLength(1);
        expect(earnings[0]).toMatchObject({ editorUserId: ids.editor, reviewRequestId: requestId, amountCents: PAY });
      }
    });

    it("pays a final approval that had no payee once one is set, then fixes the payee (409 EARNING_ACCRUED)", async () => {
      const w = await payable(null);
      const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
      expect((await decide("pm2", requestId)).statusCode).toBe(201);
      expect(await earningsOf(w.deliverableId)).toHaveLength(0);

      const set = await put("owner", w.deliverableId, { userId: ids.editor, expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion });
      expect(set.statusCode, set.body).toBe(200);
      const earnings = await earningsOf(w.deliverableId);
      expect(earnings).toHaveLength(1);
      expect(json(set).earning).toEqual({ status: "accrued", ledgerEntryId: earnings[0]!.id, payeeUserId: ids.editor });
      expect(earnings[0]).toMatchObject({ reviewRequestId: requestId, createdById: ids.owner, amountCents: PAY });

      const change = await put("owner", w.deliverableId, { userId: ids.editor2, expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion });
      expect([change.statusCode, json(change).code]).toEqual([409, "EARNING_ACCRUED"]);
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBe(ids.editor);
    });
  });
});
