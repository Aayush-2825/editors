/**
 * Two people may enter one link with one address and different names (the B6a
 * review). What each writes keeps the name typed in their own session, for
 * every reader; the identity's name belongs to whoever used the address first.
 */
import { randomUUID } from "node:crypto";
import { comments, eq, guestIdentities, guestSessions, reviewDecisions, versions } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { as, ids, json, open, startReviewsHarness, stopHarness, versionRow, world } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

const FIRST = "Samantha Private";
const SECOND = "Omar Second";
const EMAIL = "shared@client.test";

/** Samantha enters first and writes nothing; Omar uses the same address and comments. */
async function twoEntrants() {
  const w = await world();
  const link = await makeLink({ deliverableId: w.deliverableId, canApprove: true });
  const [first, second] = [new Browser(), new Browser()];
  expect((await first.enter(link.token, { name: FIRST, email: EMAIL })).statusCode).toBe(200);
  expect((await second.enter(link.token, { name: SECOND, email: EMAIL })).statusCode).toBe(200);
  const posted = await second.comment(link.token, w.versionId, "From Omar");
  expect(posted.statusCode, posted.body).toBe(201);
  const [identity] = await handle.db.select().from(guestIdentities).where(eq(guestIdentities.shareLinkId, link.id));
  return { ...w, link, first, second, posted, commentId: json(posted).comment.id as string, identityId: identity!.id };
}

describe("the name on a guest's comment", () => {
  it("is the one of the session that wrote it, in every answer", async () => {
    const w = await twoEntrants();
    const versionUrl = `/videos/versions/${w.versionId}`;
    const answers = {
      "the comment's own answer": w.posted.body,
      "the writer's page": (await w.second.view(w.link.token)).body,
      "the staff comments": (await as("pm", "GET", `${versionUrl}/comments`)).body,
      "the client's comments": (await as("client", "GET", `${versionUrl}/comments`)).body,
      "resolving it": (await as("pm", "POST", `/comments/${w.commentId}/resolve`)).body,
    };
    for (const [where, body] of Object.entries(answers)) {
      expect(body, where).toContain(SECOND);
      expect(body, where).not.toContain(FIRST);
    }
  });

  it("stays with each of two comments, and the first entrant sees both as written", async () => {
    const w = await twoEntrants();
    expect((await w.first.comment(w.link.token, w.versionId, "From Samantha")).statusCode).toBe(201);
    for (const browser of [w.first, w.second]) {
      const { comments: shown } = json(await browser.view(w.link.token)) as { comments: { plainText: string; author: { name: string } }[] };
      expect(Object.fromEntries(shown.map((c) => [c.plainText, c.author.name]))).toEqual({ "From Omar": SECOND, "From Samantha": FIRST });
    }
    const stored = await handle.db.select({ text: comments.plainText, name: comments.guestName }).from(comments).where(eq(comments.versionId, w.versionId));
    expect(Object.fromEntries(stored.map((c) => [c.text, c.name]))).toEqual({ "From Omar": SECOND, "From Samantha": FIRST });
  });

  it("is empty on a member's comment", async () => {
    const w = await world();
    const posted = await as("pm", "POST", `/videos/versions/${w.versionId}/comments`, { body: "Mine", frame: null });
    const [row] = await handle.db.select().from(comments).where(eq(comments.id, json(posted).comment.id));
    expect(row).toMatchObject({ authorUserId: ids.pm, guestName: null });
  });
});

describe("the name on a guest's decision", () => {
  it("is the one of the session that decided", async () => {
    const w = await twoEntrants();
    await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
    const requestId = await open(w, "pm", { stage: "client", isFinal: true, reviewers: [{ guestEmail: EMAIL }] });
    // Both sessions are verified; the one that sends the request signs it.
    await handle.db.update(guestSessions).set({ verifiedAt: new Date() }).where(eq(guestSessions.shareLinkId, w.link.id));
    const url = `/api/v1/share/${w.link.token}/review-requests/${requestId}/decisions`;
    const decided = await w.second.send("POST", url, { decision: "approve" }, { "idempotency-key": randomUUID() });
    expect(decided.statusCode, decided.body).toBe(201);
    const [row] = await handle.db.select().from(reviewDecisions).where(eq(reviewDecisions.requestId, requestId));
    expect(row).toMatchObject({ decidedByKind: "guest", decidedById: w.identityId, guestName: SECOND });

    const detail = await as("pm", "GET", `/videos/versions/${w.versionId}`);
    expect(json(detail).decisions).toMatchObject([{ by: { name: SECOND, kind: "guest" } }]);
    expect(detail.body).not.toContain(FIRST);
    expect((await versionRow(w.versionId)).reviewStatus).toBe("approved");
  });
});
