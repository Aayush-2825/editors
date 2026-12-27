/**
 * Reviews of a script's published version (RG2; SCRIPTS-V2 §5, §8 and STORYBOARDS-PLAN §3, §8):
 * the same routes, seats and rules as for a video, and what is different about a script.
 */
import { randomUUID } from "node:crypto";
import {
  auditLogs, clientProjectAccess, clients, comments, editorLedgerEntries, eq, notifications, outboxEvents, projects, reviewRequestReviewers, scripts, scriptVersions, workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eventRows, inboxOf, runEmail, runInbox } from "../test/consume.js";
import { analyzeTestDatabase, handle } from "../test/fixtures.js";
import { as, category, decide, decisionsOf, ids, json, open, requestRow, startReviewsHarness, stopHarness, versionRow, world, type Who } from "../test/reviews-harness.js";
import { queriesOf } from "../test/queries.js";
import { ask, openOnScript, scriptRow, scriptVersionRow, scriptWorld } from "../test/script-reviews.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);

const outcome = (answer: { statusCode: number; json: () => unknown }) => [answer.statusCode, json(answer).code];
const seat = (...who: Who[]) => who.map((each) => ({ userId: ids[each] }));
const auditOf = (id: string) => handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, id)).orderBy(auditLogs.createdAt);
const publish = (who: Who, scriptId: string, body: object = { label: "Next" }) => as(who, "POST", `/scripts/${scriptId}/versions`, body);

describe("asking for a review of a script", () => {
  it("answers as for a video, and names the script as its subject", async () => {
    const w = await scriptWorld();
    const answer = await ask(w, "writer", { reviewers: seat("pm") });
    expect(answer.statusCode, answer.body).toBe(201);
    const { reviewRequest, version, task } = json(answer);
    expect(task).toBeNull();
    expect(version).toEqual({ id: w.versionId, reviewStatus: "in_review", rowVersion: 1 });
    expect(reviewRequest).toMatchObject({
      versionId: null, stage: "internal", rule: "any", isFinal: false, status: "open",
      subject: { kind: "script_version", id: w.versionId, containerId: w.scriptId, title: "Opening" },
      reviewers: [{ userId: ids.pm, state: "pending" }],
    });
    expect(await scriptRow(w.scriptId)).toMatchObject({ approvalStatus: "in_review", productionStatus: "drafted" });
    const [event] = await eventRows(handle, [reviewRequest.id]);
    expect(event).toMatchObject({ type: "review.requested", payload: { deliverableId: null, versionId: null, subject: { kind: "script_version", containerId: w.scriptId, versionId: w.versionId } } });
  });

  it("a video's request names its subject too, and keeps what it had", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { reviewers: seat("pm2") });
    const { openRequest } = json(await as("pm", "GET", `/videos/versions/${w.versionId}`));
    expect(openRequest).toMatchObject({ id: requestId, versionId: w.versionId, subject: { kind: "version", id: w.versionId, containerId: w.deliverableId, title: "Hero" } });
  });

  it.each([
    ["owner", 201], ["pm", 201], ["writer", 201], ["editor", 403], ["client", 404],
  ] as const)("internal, by %s: %s", async (who, status) => {
    const w = await scriptWorld();
    expect((await ask(w, who, { reviewers: seat("pm2") })).statusCode).toBe(status);
  });

  it("another scriptwriter's version is not theirs to send, and the client's review is the managers'", async () => {
    const w = await scriptWorld({}, { createdByUserId: ids.pm });
    expect((await ask(w, "writer", { reviewers: seat("pm2") })).statusCode).toBe(403);
    const own = await scriptWorld({}, { isClientVisible: true });
    expect((await ask(own, "writer", { stage: "client", reviewers: seat("client") })).statusCode).toBe(403);
    expect((await ask(own, "pm", { stage: "client", reviewers: seat("client") })).statusCode).toBe(201);
  });

  it("needs a project, a live script and a published version, and says which is missing", async () => {
    const homeless = await scriptWorld({ projectId: null });
    expect(outcome(await ask(homeless, "pm", { reviewers: seat("pm2") }))).toEqual([422, "SCRIPT_NEEDS_PROJECT"]);
    expect(outcome(await as("pm", "GET", `/script-versions/${homeless.versionId}/reviewer-candidates?stage=internal`))).toEqual([422, "SCRIPT_NEEDS_PROJECT"]);
    const archived = await scriptWorld({ archivedAt: new Date() });
    expect(outcome(await ask(archived, "pm", { reviewers: seat("pm2") }))).toEqual([409, "SCRIPT_ARCHIVED"]);
    const snapshot = await scriptWorld({}, { reason: "restore" });
    expect((await ask(snapshot, "pm", { reviewers: seat("pm2") })).statusCode).toBe(404);
    const gone = await scriptWorld({ deletedAt: new Date() });
    expect((await ask(gone, "pm", { reviewers: seat("pm2") })).statusCode).toBe(404);
    expect(await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, homeless.versionId))).toEqual([]);
  });

  it("the client can be asked first, and is shown the version by the same act", async () => {
    const w = await scriptWorld();
    expect(outcome(await ask(w, "pm", { stage: "client", reviewers: seat("client") }))).toEqual([422, "CLIENT_VISIBILITY_REQUIRED"]);
    await openOnScript(w, "pm", { stage: "client", reviewers: seat("client"), makeClientVisible: true });
    expect((await scriptVersionRow(w.versionId)).isClientVisible).toBe(true);
    expect((await auditOf(w.scriptId)).at(-1)).toMatchObject({ action: "script.client_visibility_changed", targetType: "script", metadata: { versionId: w.versionId, before: false, after: true } });
  });

  it("seats and candidates: never the publisher, and a client only with a grant", async () => {
    const w = await scriptWorld({}, { createdByUserId: ids.pm });
    const candidates = async (stage: string) =>
      (json(await as("owner", "GET", `/script-versions/${w.versionId}/reviewer-candidates?stage=${stage}`)).candidates as { userId: string }[]).map((row) => row.userId);
    const team = await candidates("internal");
    expect(team).toEqual(expect.arrayContaining([ids.owner, ids.owner2, ids.pm2]));
    expect(team).not.toContain(ids.pm);
    expect(team).not.toContain(ids.writer);
    expect(await candidates("client")).toEqual([ids.client]);
    for (const [stage, who] of [["internal", "pm"], ["internal", "editor"], ["client", "client2"], ["client", "pm2"]] as const) {
      expect(outcome(await ask(w, "owner", { stage, reviewers: seat(who), ...(stage === "client" ? { makeClientVisible: true } : {}) })), who).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    }
  });

  it("a publisher whose account is gone leaves a version anyone eligible may review", async () => {
    const w = await scriptWorld({}, { createdByUserId: null });
    const requestId = await openOnScript(w, "pm", { reviewers: seat("pm") });
    expect((await decide("pm", requestId)).statusCode).toBe(201);
  });

  it("the same key asks once, and a second request on the version is refused", async () => {
    const w = await scriptWorld();
    const key = randomUUID();
    const body = { stage: "internal", expectedRowVersion: 0, reviewers: seat("pm2") };
    const first = await as("pm", "POST", `/script-versions/${w.versionId}/review-requests`, body, key);
    const again = await as("pm", "POST", `/script-versions/${w.versionId}/review-requests`, body, key);
    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(json(again).reviewRequest.id).toBe(json(first).reviewRequest.id);
    expect((await ask(w, "pm", { reviewers: seat("pm2") })).statusCode).toBe(409);
  });
});

describe("deciding on a script", () => {
  it("a final approval approves the script, pays nobody and moves no task", async () => {
    await handle.db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, "a"));
    const w = await scriptWorld();
    const beside = await world();
    const ledger = await handle.db.select().from(editorLedgerEntries);
    const requestId = await openOnScript(w, "pm", { stage: "client", reviewers: seat("client"), makeClientVisible: true });
    const answer = await decide("client", requestId);
    expect(answer.statusCode, answer.body).toBe(201);
    // As for a video: the client is told the state of the version and nothing of the request.
    expect(json(answer)).toEqual({ version: { id: w.versionId, reviewStatus: "approved" } });
    expect(await scriptRow(w.scriptId)).toMatchObject({ approvalStatus: "approved", productionStatus: "approved" });
    expect(await handle.db.select().from(editorLedgerEntries)).toEqual(ledger);
    expect(await category(beside.taskId)).toBe("in_progress");
    const completed = (await eventRows(handle, [requestId], ["review.completed"]))[0];
    expect(completed?.payload).toMatchObject({ outcome: "approved", isFinal: true, earning: null });
  });

  it("the team's approval is not the end of it, and staff read the whole answer", async () => {
    const w = await scriptWorld();
    const requestId = await openOnScript(w, "writer", { reviewers: seat("pm") });
    const body = json(await decide("pm", requestId));
    expect(body).toMatchObject({ version: { reviewStatus: "internal_approved" }, task: null, reviewRequest: { status: "approved", subject: { id: w.versionId } } });
    expect(await scriptRow(w.scriptId)).toMatchObject({ approvalStatus: "in_review", productionStatus: "drafted" });
  });

  it("changes need a reason, or an open comment of theirs on this version", async () => {
    const w = await scriptWorld();
    const requestId = await openOnScript(w, "pm", { rule: "all", reviewers: seat("pm2", "owner2") });
    const change = { decision: "request_changes" };
    expect(outcome(await decide("pm2", requestId, change))).toEqual([422, "REASON_REQUIRED"]);
    const say = (set: object) =>
      handle.db.insert(comments).values({ id: randomUUID(), workspaceId: "a", scriptId: w.scriptId, body: {}, plainText: "Too long", authorUserId: ids.pm2, audience: "internal", ...set });
    await say({}); // on the live draft: not about this version
    expect(outcome(await decide("pm2", requestId, change))).toEqual([422, "REASON_REQUIRED"]);
    await say({ scriptVersionId: w.versionId });
    expect((await decide("pm2", requestId, change)).statusCode).toBe(201);
    expect((await scriptVersionRow(w.versionId)).reviewStatus).toBe("changes_requested");
    expect((await scriptRow(w.scriptId)).approvalStatus).toBe("draft");
  });

  it("who may decide: the seated, and nobody on what they published", async () => {
    const w = await scriptWorld({}, { createdByUserId: ids.pm });
    const requestId = await openOnScript(w, "owner", { reviewers: seat("pm2") });
    const own = await decide("pm", requestId);
    expect([own.statusCode, json(own).reason]).toEqual([403, "separation_of_duties"]);
    expect((await decide("owner2", requestId)).statusCode).toBe(403);
    expect((await decide("writer", requestId)).statusCode).toBe(403);
    expect((await decide("client", requestId)).statusCode).toBe(404);
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    expect(outcome(await decide("pm2", requestId))).toEqual([409, "REQUEST_CLOSED"]);
    expect(await decisionsOf(requestId)).toHaveLength(1);
  });

  it("a request closed by a newer one is closed, whatever is open now", async () => {
    const w = await scriptWorld();
    const first = await openOnScript(w, "pm", { reviewers: seat("pm2") });
    const { rowVersion } = await requestRow(first);
    expect((await as("pm", "POST", `/review-requests/${first}/cancel`, { expectedRowVersion: rowVersion })).statusCode).toBe(200);
    expect((await scriptVersionRow(w.versionId)).reviewStatus).toBe("draft");
    const second = await openOnScript(w, "pm", { reviewers: seat("pm2") });
    expect(outcome(await decide("pm2", first))).toEqual([409, "REQUEST_CLOSED"]);
    expect((await decide("pm2", second)).statusCode).toBe(201);
  });

  it("amends the seats, and closes when the last holdout is taken out", async () => {
    const w = await scriptWorld();
    const requestId = await openOnScript(w, "pm", { rule: "all", isFinal: true, reviewers: seat("pm2") });
    const added = await as("pm", "PATCH", `/review-requests/${requestId}/reviewers`, { add: seat("owner2"), expectedRowVersion: 0 }, null);
    expect(added.statusCode, added.body).toBe(200);
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    const holdout = json(added).reviewRequest.reviewers.find((row: { userId: string }) => row.userId === ids.owner2).id;
    const { rowVersion } = await requestRow(requestId);
    const removed = await as("pm", "PATCH", `/review-requests/${requestId}/reviewers`, { remove: [holdout], expectedRowVersion: rowVersion }, null);
    expect(json(removed)).toMatchObject({ reviewRequest: { status: "approved" }, version: { reviewStatus: "approved" }, task: null });
  });

  it("`approve` in `_perm` is what the decision answers, for every role and state", async () => {
    const cases: [string, () => Promise<{ versionId: string; requestId: string }>][] = [
      ["internal", async () => {
        const w = await scriptWorld({}, { createdByUserId: ids.pm });
        return { ...w, requestId: await openOnScript(w, "owner", { rule: "all", reviewers: seat("pm2", "owner2") }) };
      }],
      ["client", async () => {
        const w = await scriptWorld();
        return { ...w, requestId: await openOnScript(w, "owner", { stage: "client", reviewers: seat("client"), makeClientVisible: true }) };
      }],
      ["closed", async () => {
        const w = await scriptWorld();
        const requestId = await openOnScript(w, "owner", { reviewers: seat("pm2") });
        await decide("pm2", requestId);
        return { ...w, requestId };
      }],
    ];
    for (const [name, make] of cases) {
      for (const who of ["owner", "owner2", "pm", "pm2", "editor", "writer"] as const) {
        const { versionId, requestId } = await make();
        const seen = await as(who, "GET", `/script-versions/${versionId}`);
        const says = seen.statusCode === 200 && json(seen).version._perm.actions.includes("approve");
        expect((await decide(who, requestId)).statusCode === 201, `${name} ${who}`).toBe(says);
      }
    }
  });
});

describe("a script version for the team", () => {
  it("shows its open request and what was decided", async () => {
    const w = await scriptWorld();
    const first = await openOnScript(w, "pm", { reviewers: seat("pm2") });
    await decide("pm2", first);
    const second = await openOnScript(w, "pm", { stage: "client", reviewers: seat("client"), makeClientVisible: true });
    const { version } = json(await as("pm", "GET", `/script-versions/${w.versionId}`));
    expect(version.openRequest).toMatchObject({ id: second, stage: "client", subject: { id: w.versionId }, _perm: { actions: expect.arrayContaining(["cancel_request"]) } });
    expect(version.decisions).toEqual([expect.objectContaining({ requestId: first, decision: "approve", by: { name: "pm2", role: "project_manager", kind: "member" } })]);
  });

  it("its switch for the client: managers, on their copy, and not while the client is being asked", async () => {
    const w = await scriptWorld();
    const flip = (who: Who, isClientVisible: boolean, expectedRowVersion: number) =>
      as(who, "PATCH", `/script-versions/${w.versionId}/visibility`, { isClientVisible, expectedRowVersion });
    expect((await flip("writer", true, 0)).statusCode).toBe(403);
    expect(outcome(await flip("pm", true, 7))).toEqual([409, "STALE_RESOURCE"]);
    expect(json(await flip("pm", true, 0)).version).toMatchObject({ id: w.versionId, isClientVisible: true, rowVersion: 1 });
    expect(json(await flip("pm", true, 1)).version).toMatchObject({ rowVersion: 1 });
    expect((await auditOf(w.scriptId)).filter((row) => row.action === "script.client_visibility_changed")).toHaveLength(1);
    await openOnScript(w, "pm", { stage: "client", reviewers: seat("client") });
    const { rowVersion } = await scriptVersionRow(w.versionId);
    expect(outcome(await flip("pm", false, rowVersion))).toEqual([409, "REVIEW_OPEN"]);
    expect((await scriptVersionRow(w.versionId)).isClientVisible).toBe(true);
  });
});

describe("a new version", () => {
  it("replaces the one under review, starts hidden, and says so in one event", async () => {
    const w = await scriptWorld({ productionStatus: "drafted" });
    const requestId = await openOnScript(w, "pm", { stage: "client", reviewers: seat("client"), makeClientVisible: true });
    const answer = await publish("writer", w.scriptId);
    expect(answer.statusCode, answer.body).toBe(201);
    const next = json(answer).version.id as string;
    expect((await requestRow(requestId)).status).toBe("superseded");
    expect((await scriptVersionRow(w.versionId)).reviewStatus).toBe("superseded");
    expect(await scriptVersionRow(next)).toMatchObject({ reviewStatus: "draft", isClientVisible: false });
    expect((await scriptRow(w.scriptId)).approvalStatus).toBe("draft");
    const events = await eventRows(handle, [next]);
    expect(events.map(({ type, aggregateType, payload }) => ({ type, aggregateType, payload }))).toEqual([
      { type: "script.version_published", aggregateType: "script_version", payload: { scriptId: w.scriptId, versionId: next, projectId: "project-a", versionNumber: 2, supersededRequestIds: [requestId] } },
    ]);
    expect(outcome(await decide("client", requestId))).toEqual([409, "REQUEST_CLOSED"]);
  });

  it("after an approval the script is drafted again and the approval stands", async () => {
    const w = await scriptWorld();
    const requestId = await openOnScript(w, "pm", { isFinal: true, reviewers: seat("pm2") });
    await decide("pm2", requestId);
    expect((await scriptRow(w.scriptId)).productionStatus).toBe("approved");
    await publish("writer", w.scriptId);
    expect(await scriptRow(w.scriptId)).toMatchObject({ productionStatus: "drafted", approvalStatus: "draft" });
    expect((await scriptVersionRow(w.versionId)).reviewStatus).toBe("approved");
  });

  it("a copy that nobody published replaces nothing", async () => {
    const w = await scriptWorld();
    const requestId = await openOnScript(w, "pm", { reviewers: seat("pm2") });
    const answer = await publish("writer", w.scriptId, { label: "Autosave", reason: "auto" });
    expect(answer.statusCode, answer.body).toBe(201);
    expect((await requestRow(requestId)).status).toBe("open");
    expect(await eventRows(handle, [json(answer).version.id])).toEqual([]);
  });

  it("the old Approve button does not speak over a review", async () => {
    const w = await scriptWorld();
    await openOnScript(w, "pm", { reviewers: seat("pm2") });
    expect(outcome(await as("pm", "POST", `/scripts/${w.scriptId}/approve`, { decision: "approved" }))).toEqual([409, "STATUS_SET_BY_REVIEW"]);
    expect((await scriptRow(w.scriptId)).approvalStatus).toBe("in_review");
  });

  it("an idea that becomes a project tells of it by ids, once", async () => {
    const w = await scriptWorld({ projectId: null });
    const convert = () => as("pm", "POST", `/scripts/${w.scriptId}/convert-to-project`, { sectionTitles: ["One"], idempotencyKey: randomUUID() });
    const answer = await convert();
    expect(answer.statusCode, answer.body).toBe(201);
    expect((await convert()).statusCode).toBe(200);
    const events = await eventRows(handle, [w.scriptId], ["script.converted"]);
    expect(events.map((row) => row.payload)).toEqual([{ scriptId: w.scriptId, projectId: json(answer).project.id }]);
  });
});

describe("losing access with a script and a video under review", () => {
  it("takes the seat on both, and closes what was waiting for it", async () => {
    const script = await scriptWorld();
    const video = await world();
    const onScript = await openOnScript(script, "owner", { rule: "all", reviewers: seat("gone", "pm2") });
    const onVideo = await open(video, "owner", { rule: "all", reviewers: seat("gone", "pm2") });
    await decide("pm2", onScript);
    await decide("pm2", onVideo);
    const left = await as("owner", "DELETE", "/members/m-gone");
    expect(left.statusCode, left.body).toBe(200);
    for (const requestId of [onScript, onVideo]) {
      expect((await requestRow(requestId)).status).toBe("approved");
      const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
      expect(seats.find((row) => row.userId === ids.gone)?.state).toBe("ineligible");
    }
    expect((await scriptVersionRow(script.versionId)).reviewStatus).toBe("internal_approved");
    expect((await versionRow(video.versionId)).reviewStatus).toBe("internal_approved");
  });

  it("a script alone is found too, and nobody left is said", async () => {
    const w = await scriptWorld();
    const requestId = await openOnScript(w, "owner", { reviewers: seat("gone2") });
    expect((await as("owner", "DELETE", "/members/m-gone2")).statusCode).toBe(200);
    expect((await requestRow(requestId)).status).toBe("open");
    expect((await eventRows(handle, [requestId], ["review.no_eligible_reviewers"]))[0]?.payload).toMatchObject({ subject: { versionId: w.versionId } });
  });

  it("a project that changes client judges the client's seats on its scripts", async () => {
    await handle.db.insert(clients).values({ id: "client-moves", workspaceId: "a", name: "Other", contactEmail: "other@starship.test" });
    await handle.db.insert(projects).values({ id: "project-moves", workspaceId: "a", name: "Moves", clientId: "client-a" });
    await handle.db.insert(clientProjectAccess).values({ id: randomUUID(), workspaceId: "a", clientId: "client-a", memberId: "m-client", projectId: "project-moves" });
    const w = await scriptWorld({ projectId: "project-moves" });
    const requestId = await openOnScript(w, "owner", { stage: "client", reviewers: seat("client"), makeClientVisible: true });
    const moved = await as("owner", "PATCH", "/projects/project-moves", { clientId: "client-moves" });
    expect(moved.statusCode, moved.body).toBe(200);
    const [row] = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    expect(row?.state).toBe("ineligible");
  });
});

describe("a script under review in the lists", () => {
  const waiting = async (who: Who) => {
    const [list, count] = await Promise.all([as(who, "GET", "/inbox?tab=needs_review&limit=50"), as(who, "GET", "/inbox/count")]);
    expect(list.statusCode, list.body).toBe(200);
    return { items: json(list).items as { id: string; title: string; linkUrl: string; _perm: Record<string, unknown> }[], count: json(count).counts.needs_review as number };
  };

  it("the Inbox lists and counts it with the videos, newest first", async () => {
    await analyzeTestDatabase();
    const before = await waiting("owner2");
    const script = await openOnScript(await scriptWorld({ title: "Cold open" }), "pm", { reviewers: seat("owner2") });
    const w = await world();
    const video = await open(w, "pm", { reviewers: seat("owner2") });
    const now = await waiting("owner2");
    expect(now.count).toBe(before.count + 2);
    expect(now.items).toHaveLength(now.count);
    expect(now.items.slice(0, 2).map((row) => row.id)).toEqual([video, script]);
    const versionId = (await requestRow(script)).scriptVersionId!;
    const scriptId = (await requestRow(script)).scriptId!;
    expect(now.items[1]).toMatchObject({
      title: "Cold open v1", linkUrl: `/scripts/${scriptId}?version=${versionId}`, project: { id: "project-a" }, _perm: { actions: expect.arrayContaining(["approve"]) },
    });
  });

  it("costs the same queries for one script as for thirty, beside a video", async () => {
    await open(await world(), "pm", { reviewers: seat("owner2") });
    const asked = async () => openOnScript(await scriptWorld(), "pm", { reviewers: seat("owner2") });
    await asked();
    await analyzeTestDatabase();
    const list = () => as("owner2", "GET", "/inbox?tab=needs_review&limit=100");
    const [few, before] = [json(await list()).items.length, await queriesOf(list)];
    for (let n = 0; n < 30; n++) await asked();
    await analyzeTestDatabase();
    expect(json(await list()).items).toHaveLength(few + 30);
    expect(before).toBeGreaterThan(0);
    expect(await queriesOf(list)).toBe(before);
  });

  it("a client's: only what they may open", async () => {
    const before = await waiting("client");
    const w = await scriptWorld({ title: "For the client" });
    const requestId = await openOnScript(w, "pm", { stage: "client", reviewers: seat("client"), makeClientVisible: true });
    const now = await waiting("client");
    expect(now.count).toBe(before.count + 1);
    expect(now.items[0]).toMatchObject({ id: requestId, linkUrl: `/portal/scripts/${w.versionId}` });
    const hiddenBy: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      ["version hidden", () => handle.db.update(scriptVersions).set({ isClientVisible: false }).where(eq(scriptVersions.id, w.versionId)), () => handle.db.update(scriptVersions).set({ isClientVisible: true }).where(eq(scriptVersions.id, w.versionId))],
      ["script archived", () => handle.db.update(scripts).set({ archivedAt: new Date() }).where(eq(scripts.id, w.scriptId)), () => handle.db.update(scripts).set({ archivedAt: null }).where(eq(scripts.id, w.scriptId))],
      ["script deleted", () => handle.db.update(scripts).set({ deletedAt: new Date() }).where(eq(scripts.id, w.scriptId)), () => handle.db.update(scripts).set({ deletedAt: null }).where(eq(scripts.id, w.scriptId))],
      ["project archived", () => handle.db.update(projects).set({ status: "archived" }).where(eq(projects.id, "project-a")), () => handle.db.update(projects).set({ status: "active" }).where(eq(projects.id, "project-a"))],
    ];
    for (const [name, hide, show] of hiddenBy) {
      await hide();
      const seen = await waiting("client");
      expect(seen.items.map((row) => row.id), name).not.toContain(requestId);
      expect(seen.items, name).toHaveLength(seen.count);
      await show();
    }
    expect((await waiting("client")).count).toBe(before.count + 1);
  });

  it("never counts as a video: not in the queue, the dashboard, the reports or a project's work", async () => {
    await analyzeTestDatabase();
    const urls = ["/review-queue", "/review-queue?stage=client", "/team-dashboard", "/workload", "/projects/project-a", "/home"];
    const read = async () => Promise.all(urls.map(async (url) => {
      const { statusCode, body } = await as("owner", "GET", url);
      return [url, statusCode, body.replace(/"(generatedAt|asOf|now)":"[^"]*"/g, "")];
    }));
    const before = await read();
    const w = await scriptWorld({ title: "Not a video" });
    const requestId = await openOnScript(w, "owner", { stage: "client", reviewers: seat("client"), makeClientVisible: true });
    expect(await read()).toEqual(before);
    await decide("client", requestId);
    expect(await read()).toEqual(before);
    expect(before.map(([, status]) => status)).toEqual(urls.map(() => 200));
  });
});

describe("telling people", () => {
  const textOf = (rows: { type: string; title: string; body: string | null; linkUrl: string | null }[]) => rows.map(({ type, title, body, linkUrl }) => ({ type, title, body, linkUrl }));
  const newest = async (who: Who, requestId: string) => textOf((await inboxOf(handle, ids[who])).filter((row) => row.targetId === requestId));

  it("asks and answers as for a video, with the script's name and word", async () => {
    const w = await scriptWorld({ title: "The Pitch" });
    const link = `/scripts/${w.scriptId}?version=${w.versionId}`;
    const requestId = await openOnScript(w, "pm", { reviewers: seat("pm2") });
    await decide("pm2", requestId);
    await runInbox(handle, [requestId]);
    expect(await newest("pm2", requestId)).toEqual([{ type: "review_requested", title: "Review requested: The Pitch", body: "pm asked you to review the script The Pitch v1.", linkUrl: link }]);
    for (const who of ["pm", "writer"] as const) {
      expect(await newest(who, requestId)).toEqual([{ type: "review_decided", title: "The Pitch approved", body: "The script The Pitch v1 was approved.", linkUrl: link }]);
    }
    // A script passes to the client by no such step, and nobody is paid for one.
    const others = await handle.db.select().from(notifications).where(eq(notifications.targetId, requestId));
    expect(others.map((row) => row.type)).not.toEqual(expect.arrayContaining(["send_to_client_ready"]));
    expect(others.map((row) => row.type)).not.toEqual(expect.arrayContaining(["payable_editor_missing"]));
  });

  it("the client's mail and item lead to the portal and say no internal status", async () => {
    const w = await scriptWorld({ title: "For you" });
    const requestId = await openOnScript(w, "pm", { stage: "client", reviewers: seat("client"), makeClientVisible: true });
    const mails: { to: string; subject: string; body: string; linkUrl?: string }[] = [];
    await runEmail(handle, [requestId], async (mail) => (mails.push(mail as never), {}));
    expect(mails).toEqual([expect.objectContaining({ to: "client@starship.test", subject: "Review requested: For you", body: "pm asked you to review the script For you v1.", linkUrl: `/portal/scripts/${w.versionId}` })]);
    expect(JSON.stringify(mails)).not.toMatch(/in_review|internal/);
  });

  it("a mail and a notice call the version what it was published as", async () => {
    const w = await scriptWorld({ title: "Published name" });
    const requestId = await openOnScript(w, "pm", { stage: "client", reviewers: seat("client"), makeClientVisible: true });
    await handle.db.update(scripts).set({ title: "Working name" }).where(eq(scripts.id, w.scriptId));
    const mails: { subject: string; body: string }[] = [];
    await runEmail(handle, [requestId], async (mail) => (mails.push(mail as never), {}));
    await runInbox(handle, [requestId]);
    expect(mails).toEqual([expect.objectContaining({ subject: "Review requested: Published name", body: "pm asked you to review the script Published name v1." })]);
    expect((await newest("client", requestId)).map(({ title }) => title)).toEqual(["Review requested: Published name"]);
    expect(json(await as("pm", "GET", `/script-versions/${w.versionId}`)).version.openRequest.subject.title).toBe("Published name");
  });

  it("whoever lost the script is told nothing of it", async () => {
    const w = await scriptWorld({ title: "Secret", visibility: "restricted", createdByUserId: ids.pm });
    const requestId = await openOnScript(w, "pm", { reviewers: seat("pm2") });
    await decide("pm2", requestId);
    await runInbox(handle, [requestId]);
    // The writer published it and is no longer on it.
    expect(await newest("writer", requestId)).toEqual([]);
  });

  it("a newer version and a cancelled request close it for those who had not answered", async () => {
    const w = await scriptWorld({ title: "Twice" });
    const first = await openOnScript(w, "pm", { reviewers: seat("pm2") });
    await publish("writer", w.scriptId);
    await runInbox(handle, [first]);
    expect((await newest("pm2", first)).find((row) => row.type === "review_closed")).toMatchObject({ title: "Review closed: Twice", body: "The script Twice v1 was replaced by a newer version." });
  });

  it("the history names the script", async () => {
    const w = await scriptWorld({ title: "In the log" });
    const requestId = await openOnScript(w, "pm", { reviewers: seat("pm2") });
    const { auditLogs: rows } = json(await as("owner", "GET", "/audit-logs?limit=20"));
    const row = (rows as { targetId: string; target: object }[]).find((each) => each.targetId === requestId);
    expect(row?.target).toMatchObject({ type: "review_request", name: "In the log" });
  });
});
