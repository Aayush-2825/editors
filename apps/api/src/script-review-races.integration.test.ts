/**
 * Two commands on one script under review, in both orders (SCRIPTS-V2 §8, STORYBOARDS-PLAN §8): the
 * script's row is held while each is started and seen to wait, so the order is chosen and not hoped for.
 */
import { randomUUID } from "node:crypto";
import { asc, eq, reviewRequestReviewers, reviewRequests, scriptVersions, users, waitForLockWaits, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { as, decide, decisionsOf, ids, json, open, requestRow, startReviewsHarness, stopHarness, versionRow, world } from "../test/reviews-harness.js";
import { ask, openOnScript, scriptRow, scriptVersionRow, scriptWorld } from "../test/script-reviews.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);

const ORDERS = [true, false] as const;
const SCRIPT = (id: string) => ({ table: "scripts", id }) as const;
const outcome = (answer: { statusCode: number; json: () => unknown }) => [answer.statusCode, json(answer).code];
const publish = (scriptId: string, label: string) => as("writer", "POST", `/scripts/${scriptId}/versions`, { label });
const statusesOf = (scriptId: string) =>
  handle.db
    .select({ number: scriptVersions.versionNumber, status: scriptVersions.reviewStatus })
    .from(scriptVersions)
    .where(eq(scriptVersions.scriptId, scriptId))
    .orderBy(asc(scriptVersions.versionNumber));
const seatsOf = (requestId: string) => handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));

/** One more manager, to be taken out of the workspace. */
async function leaver() {
  const id = randomUUID();
  await handle.db.insert(users).values({ id, email: `${id}@starship.test`, name: "Leaver" });
  await handle.db.insert(workspaceMembers).values({ id: `m-${id}`, workspaceId: "a", userId: id, role: "project_manager" });
  return { userId: id, leave: () => as("owner", "DELETE", `/members/m-${id}`) };
}

describe("publish × decide", () => {
  it.each(ORDERS)("decide first: %s", async (decideFirst) => {
    const w = await scriptWorld();
    const requestId = await openOnScript(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    const deciding = () => decide("pm2", requestId);
    const publishing = () => publish(w.scriptId, "Two");
    if (decideFirst) {
      const [decided, published] = await inOrder(SCRIPT(w.scriptId), deciding, publishing);
      expect([decided.statusCode, published.statusCode]).toEqual([201, 201]);
      expect((await requestRow(requestId)).status).toBe("approved");
      expect(await statusesOf(w.scriptId)).toEqual([{ number: 1, status: "approved" }, { number: 2, status: "draft" }]);
      expect(await decisionsOf(requestId)).toHaveLength(1);
    } else {
      const [published, decided] = await inOrder(SCRIPT(w.scriptId), publishing, deciding);
      expect([published.statusCode, outcome(decided)]).toEqual([201, [409, "REQUEST_CLOSED"]]);
      expect((await requestRow(requestId)).status).toBe("superseded");
      expect(await statusesOf(w.scriptId)).toEqual([{ number: 1, status: "superseded" }, { number: 2, status: "draft" }]);
      expect(await decisionsOf(requestId)).toEqual([]);
    }
    expect(await scriptRow(w.scriptId)).toMatchObject({ approvalStatus: "draft", productionStatus: "drafted" });
  });
});

describe("publish × ask", () => {
  it.each(ORDERS)("ask first: %s", async (askFirst) => {
    const w = await scriptWorld();
    const asking = () => ask(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    // `ask` reads the version before it sends; both are on the way once they wait for the script.
    const publishing = () => publish(w.scriptId, "Two");
    const requests = () => handle.db.select().from(reviewRequests).where(eq(reviewRequests.scriptId, w.scriptId));
    if (askFirst) {
      const [asked, published] = await inOrder(SCRIPT(w.scriptId), asking, publishing);
      expect([asked.statusCode, published.statusCode]).toEqual([201, 201]);
      expect((await requests()).map((row) => row.status)).toEqual(["superseded"]);
    } else {
      const [published, asked] = await inOrder(SCRIPT(w.scriptId), publishing, asking);
      expect([published.statusCode, asked.statusCode]).toEqual([201, 409]);
      expect(await requests()).toEqual([]);
    }
    expect((await statusesOf(w.scriptId))[0]).toEqual({ number: 1, status: "superseded" });
  });
});

describe("archive × what an archived script takes no more", () => {
  const archive = (scriptId: string, expectedRowVersion = 0) => as("pm", "POST", `/scripts/${scriptId}/archive`, { expectedRowVersion });

  it.each(ORDERS)("publish, first: %s", async (publishFirst) => {
    const w = await scriptWorld();
    const publishing = () => publish(w.scriptId, "Two");
    const archiving = () => archive(w.scriptId);
    if (publishFirst) {
      const [published, archived] = await inOrder(SCRIPT(w.scriptId), publishing, archiving);
      expect([published.statusCode, archived.statusCode]).toEqual([201, 200]);
      expect(await statusesOf(w.scriptId)).toHaveLength(2);
    } else {
      const [archived, published] = await inOrder(SCRIPT(w.scriptId), archiving, publishing);
      expect([archived.statusCode, outcome(published)]).toEqual([200, [409, "SCRIPT_ARCHIVED"]]);
      expect(await statusesOf(w.scriptId)).toEqual([{ number: 1, status: "draft" }]);
    }
  });

  it.each(ORDERS)("a request, first: %s", async (askFirst) => {
    const w = await scriptWorld();
    const asking = () => ask(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    const archiving = () => archive(w.scriptId);
    const requests = () => handle.db.select().from(reviewRequests).where(eq(reviewRequests.scriptId, w.scriptId));
    if (askFirst) {
      const [asked, archived] = await inOrder(SCRIPT(w.scriptId), asking, archiving);
      // Who archives saw it before it was in review, and is told to look again.
      expect([asked.statusCode, outcome(archived)]).toEqual([201, [409, "STALE_RESOURCE"]]);
      expect((await archive(w.scriptId, (await scriptRow(w.scriptId)).rowVersion)).statusCode).toBe(200);
      // The request stays open: put back, the script is where it was.
      expect((await requests()).map((row) => row.status)).toEqual(["open"]);
    } else {
      const [archived, asked] = await inOrder(SCRIPT(w.scriptId), archiving, asking);
      expect([archived.statusCode, outcome(asked)]).toEqual([200, [409, "SCRIPT_ARCHIVED"]]);
      expect(await requests()).toEqual([]);
    }
  });

  it("a conversion that waited for the archive is refused, and makes no project", async () => {
    const w = await scriptWorld();
    const converting = () => as("pm", "POST", `/scripts/${w.scriptId}/convert-to-project`, { idempotencyKey: randomUUID() });
    const [archived, converted] = await inOrder(SCRIPT(w.scriptId), () => archive(w.scriptId), converting);
    expect([archived.statusCode, outcome(converted)]).toEqual([200, [409, "SCRIPT_ARCHIVED"]]);
    expect(await scriptRow(w.scriptId)).toMatchObject({ projectId: "project-a", convertedProjectId: null });
  });
});

describe("two of the same", () => {
  it("two publishes: two numbers, and only the last is not replaced", async () => {
    const w = await scriptWorld();
    const [a, b] = await inOrder(SCRIPT(w.scriptId), () => publish(w.scriptId, "Two"), () => publish(w.scriptId, "Three"));
    expect([a, b].map((answer) => [answer.statusCode, json(answer).version.versionNumber])).toEqual([[201, 2], [201, 3]]);
    expect((await statusesOf(w.scriptId)).map((row) => row.status)).toEqual(["superseded", "superseded", "draft"]);
  });

  it("two requests on one version: one opens", async () => {
    const w = await scriptWorld();
    const asking = () => ask(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    const [a, b] = await inOrder(SCRIPT(w.scriptId), asking, asking);
    expect([a.statusCode, b.statusCode]).toEqual([201, 409]);
    expect((await scriptVersionRow(w.versionId)).reviewStatus).toBe("in_review");
  });
});

describe("losing access with a script and a video open", () => {
  /** Both wait for `leaving` and for pm2, who has the last word on the one that is decided. */
  async function both(userId: string) {
    const script = await scriptWorld();
    const video = await world();
    const reviewers = [{ userId }, { userId: ids.pm2 }];
    return { script, video, onScript: await openOnScript(script, "owner", { rule: "all", reviewers }), onVideo: await open(video, "owner", { rule: "all", reviewers }) };
  }
  type Both = Awaited<ReturnType<typeof both>>;
  const kinds = ["script", "video"] as const;
  const held = (b: Both, kind: (typeof kinds)[number]) => (kind === "script" ? SCRIPT(b.script.scriptId) : ({ table: "deliverables", id: b.video.deliverableId } as const));

  it.each(kinds.flatMap((kind) => ORDERS.map((leaveFirst) => ({ kind, leaveFirst }))))("× decide on the $kind, leaving first: $leaveFirst", async ({ kind, leaveFirst }) => {
    const { userId, leave } = await leaver();
    const b = await both(userId);
    const [mine, other] = kind === "script" ? [b.onScript, b.onVideo] : [b.onVideo, b.onScript];
    const deciding = () => decide("pm2", mine);
    const [left, decided] = leaveFirst
      ? await inOrder(held(b, kind), leave, deciding)
      : (await inOrder(held(b, kind), deciding, leave)).reverse();
    expect([left!.statusCode, decided!.statusCode]).toEqual([200, 201]);
    // Whoever came first, the last word on this one is in and nobody else is waited for.
    expect((await requestRow(mine)).status).toBe("approved");
    expect((await requestRow(other)).status).toBe("open");
    for (const requestId of [mine, other]) expect((await seatsOf(requestId)).find((row) => row.userId === userId)?.state).toBe("ineligible");
    const { reviewStatus } = kind === "script" ? await scriptVersionRow(b.script.versionId) : await versionRow(b.video.versionId);
    expect(reviewStatus).toBe("internal_approved");
  });

  it("takes every script before any video, and every one of them before a request", async () => {
    const { userId, leave } = await leaver();
    const b = await both(userId);
    const isLocked = async (table: string, id: string) => {
      const probe = await handle.pool.connect();
      try {
        await probe.query("BEGIN");
        await probe.query(`select 1 from ${table} where id = $1 for update nowait`, [id]);
        return false;
      } catch (error) {
        expect((error as { code?: string }).code).toBe("55P03");
        return true;
      } finally {
        await probe.query("ROLLBACK");
        probe.release();
      }
    };
    const holder = await handle.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("select 1 from deliverables where id = $1 for update", [b.video.deliverableId]);
      const leaving = leave().then((response) => response);
      await waitForLockWaits(handle.pool, 1);
      // It waits for the video with the script in hand, and has touched no request yet.
      expect(await isLocked("scripts", b.script.scriptId)).toBe(true);
      expect(await isLocked("review_requests", b.onScript)).toBe(false);
      expect(await isLocked("script_versions", b.script.versionId)).toBe(false);
      await holder.query("COMMIT");
      expect((await leaving).statusCode).toBe(200);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  });

  it("two people leave at once, each with a seat on both: neither waits on the other for ever", async () => {
    const [one, two] = [await leaver(), await leaver()];
    const script = await scriptWorld();
    const video = await world();
    const reviewers = [{ userId: one.userId }, { userId: two.userId }, { userId: ids.pm2 }];
    const onScript = await openOnScript(script, "owner", { rule: "all", reviewers });
    const onVideo = await open(video, "owner", { rule: "all", reviewers });
    const [a, b] = await inOrder({ table: "deliverables", id: video.deliverableId }, one.leave, two.leave);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    for (const requestId of [onScript, onVideo]) {
      expect((await seatsOf(requestId)).filter((row) => row.state === "ineligible")).toHaveLength(2);
    }
  });
});
