/**
 * B3a (Q5): the staff version page carries every decision of the version, with
 * its reason. Clients never do.
 */
import { eq, generateId, guestIdentities, reviewDecisions, reviewRequestReviewers, shareLinks, tasks, versions, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import {
  as,
  decide,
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

const versionPage = async (who: Who, versionId: string) => {
  const response = await as(who, "GET", `/videos/versions/${versionId}`);
  expect(response.statusCode, response.body).toBe(200);
  return response;
};

const person = (who: Who, role: string, kind: string) => ({ name: who, role, kind });

/** An internal approval by pm2 (cancelled ALL request), a second approval, then the client asks for changes. */
async function history() {
  const w = await world();
  const first = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner2 }] });
  expect((await decide("pm2", first)).statusCode).toBe(201);
  const cancelled = await as("pm", "POST", `/review-requests/${first}/cancel`, { expectedRowVersion: (await requestRow(first)).rowVersion });
  expect(cancelled.statusCode, cancelled.body).toBe(200);
  const second = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
  expect((await decide("pm", second)).statusCode).toBe(201);
  const third = await open(w, "pm", { stage: "client", reviewers: [{ userId: ids.client }] });
  const decided = await decide("client", third, { decision: "request_changes", reason: "Trim the opening" });
  expect(decided.statusCode, decided.body).toBe(201);
  return { w, first, second, third, decided };
}

describe("decisions on the staff version page", () => {
  it("is empty before anyone decides", async () => {
    const w = await world();
    expect(json(await versionPage("pm", w.versionId)).decisions).toEqual([]);
  });

  it("lists every request of the version, oldest first, for staff including the assigned editor", async () => {
    const { w, first, second, third } = await history();
    const at = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    const expected = [
      { requestId: first, stage: "internal", decision: "approve", reason: null, by: person("pm2", "project_manager", "member"), createdAt: at },
      { requestId: second, stage: "internal", decision: "approve", reason: null, by: person("pm", "project_manager", "member"), createdAt: at },
      { requestId: third, stage: "client", decision: "request_changes", reason: "Trim the opening", by: person("client", "client_reviewer", "client"), createdAt: at },
    ];
    for (const who of ["owner", "pm", "editor"] as const) {
      expect(json(await versionPage(who, w.versionId)).decisions, who).toEqual(expected);
    }
    const other = await world();
    expect(json(await versionPage("pm", other.versionId)).decisions).toEqual([]);
  });

  it("names a guest by their display name, and keeps a removed member's name without a role", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { rule: "any", reviewers: [{ userId: ids.pm }] });
    const linkId = generateId();
    const guestId = generateId();
    const guestSeat = generateId();
    await handle.db.insert(shareLinks).values({
      id: linkId, workspaceId: "a", tokenHash: linkId, scopeType: "deliverable", mode: "review", deliverableId: w.deliverableId,
    });
    await handle.db.insert(guestIdentities).values({ id: guestId, workspaceId: "a", shareLinkId: linkId, email: "gina@example.com", displayName: "Someone Before Her" });
    await handle.db.insert(reviewRequestReviewers).values({ id: guestSeat, workspaceId: "a", requestId, guestEmail: "gina@example.com" });
    await handle.db.insert(reviewDecisions).values({
      id: generateId(), workspaceId: "a", requestId, reviewerId: guestSeat, decision: "approve", decidedByKind: "guest", decidedById: guestId, guestName: "Gina Guest",
    });
    const [seat] = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    await handle.db.insert(reviewDecisions).values({
      id: generateId(), workspaceId: "a", requestId, reviewerId: seat!.id, decision: "approve", decidedByKind: "member", decidedById: ids.leaver,
    });
    await handle.db.delete(workspaceMembers).where(eq(workspaceMembers.userId, ids.leaver));
    const response = await versionPage("pm", w.versionId);
    expect(json(response).decisions.map((row: { by: object }) => row.by)).toEqual([
      { name: "Gina Guest", role: null, kind: "guest" },
      { name: "leaver", role: null, kind: "member" },
    ]);
    // The seat list shows staff the guest's address; the decision history never does.
    expect(JSON.stringify(json(response).decisions)).not.toContain("@");
  });

  it("is never on a client's answers", async () => {
    const { w, decided } = await history();
    expect(json(decided)).toEqual({ version: { id: w.versionId, reviewStatus: "changes_requested" } });
    const page = await versionPage("client", w.versionId);
    expect(json(page)).not.toHaveProperty("decisions");
    const project = await as("client", "GET", "/projects/project-a/videos");
    const portal = await as("client", "GET", "/portal");
    for (const body of [page.body, project.body, portal.body]) {
      expect(body).not.toContain("decisions");
      expect(body).not.toContain("Trim the opening");
      expect(body).not.toContain("pm2");
    }
  });
});

/** The matrix rows B3a lists (§3), as HTTP answers. */
describe("review actions over HTTP", () => {
  it("a client seat on a version that is not client-visible is 404", async () => {
    const w = await world();
    await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
    const requestId = await open(w, "pm", { stage: "client", reviewers: [{ userId: ids.client }] });
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, w.versionId));
    for (const decision of ["approve", "request_changes"]) {
      const response = await decide("client", requestId, { decision, reason: "No" });
      expect([response.statusCode, json(response).code]).toEqual([404, "NOT_FOUND"]);
    }
  });

  it("a decided seat on an open ALL request is 409 ALREADY_DECIDED", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    const again = await decide("pm2", requestId);
    expect([again.statusCode, json(again).code]).toEqual([409, "ALREADY_DECIDED"]);
  });

  it("a task-scoped editor amends and cancels their own request, not another's", async () => {
    for (const [requester, amended, cancelled] of [["editor2", 200, 200], ["pm", 403, 403]] as const) {
      const w = await world();
      await handle.db.update(tasks).set({ assigneeId: ids.editor2 }).where(eq(tasks.id, w.taskId));
      const requestId = await open(w, requester, { reviewers: [{ userId: ids.pm }] });
      const amend = await as("editor2", "PATCH", `/review-requests/${requestId}/reviewers`, {
        add: [{ userId: ids.pm2 }],
        expectedRowVersion: (await requestRow(requestId)).rowVersion,
      }, null);
      expect(amend.statusCode, amend.body).toBe(amended);
      const cancel = await as("editor2", "POST", `/review-requests/${requestId}/cancel`, {
        expectedRowVersion: (await requestRow(requestId)).rowVersion,
      });
      expect(cancel.statusCode, cancel.body).toBe(cancelled);
    }
  });
});
