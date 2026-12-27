/**
 * B6b: a guest's code and decision. The code proves the address for the session
 * that entered it, never for the address (D10). A decision needs the link's
 * permission, a verified session and a seat, all read again under locks:
 * `share_links` FOR SHARE → `guest_sessions` FOR SHARE → the review chain.
 */
import { randomUUID } from "node:crypto";
import {
  and, auditLogs, createRepository, deliverables, editorCompensationProfiles, editorLedgerEntries, emailDeliveries, eq, guestIdentities, guestSessions, outboxEvents, reviewRequestReviewers, shareLinks, versions, workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { guestCodes, guestMail, handle } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { as, decisionsOf, deliverableRow, ids, open, requestRow, startReviewsHarness, stopHarness, versionRow, world } from "../test/reviews-harness.js";
import { openOnScript, scriptVersionRow, scriptWorld } from "../test/script-reviews.js";
import { deleteDeliverable, deleteVersion } from "./commands/deliverables.js";
import { reviews } from "./commands/reviews.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);
beforeEach(() => void guestCodes.splice(0));

const GINA = { name: "Gina", email: "gina@client.test" };
type World = Awaited<ReturnType<typeof world>>;

const base = (token: string) => `/api/v1/share/${token}`;
const ask = (browser: Browser, token: string) => browser.send("POST", `${base(token)}/verification`, {});
const confirm = (browser: Browser, token: string, code: string) => browser.send("POST", `${base(token)}/verification/confirm`, { code });
const decide = (browser: Browser, token: string, requestId: string, body: object = { decision: "approve" }, key = randomUUID()) =>
  browser.send("POST", `${base(token)}/review-requests/${requestId}/decisions`, body, { "idempotency-key": key });
const answer = (response: { statusCode: number; body: string }) => {
  const body = JSON.parse(response.body) as { code?: string; reason?: string };
  return response.statusCode < 400 ? [response.statusCode] : [response.statusCode, body.reason ?? body.code];
};
const codeOf = (response: { statusCode: number; body: string }) => [response.statusCode, (JSON.parse(response.body) as { code?: string }).code];

const sessionOf = async (shareLinkId: string) =>
  (await handle.db.select().from(guestSessions).where(eq(guestSessions.shareLinkId, shareLinkId)))[0]!;
const setSession = (shareLinkId: string, set: Partial<typeof guestSessions.$inferInsert>) =>
  handle.db.update(guestSessions).set(set).where(eq(guestSessions.shareLinkId, shareLinkId));
/** A code that is not `code`. */
const wrong = (code: string) => (code === "000000" ? "111111" : "000000");
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);

/** An approved cut with an open client-stage request and these seats. */
async function requested(reviewers: object[] = [{ guestEmail: GINA.email }]) {
  const w = await world();
  await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
  const requestId = await open(w, "pm", { stage: "client", isFinal: true, reviewers });
  return { ...w, requestId };
}
const linkTo = (w: World, over: Partial<typeof shareLinks.$inferInsert> = {}) => makeLink({ deliverableId: w.deliverableId, canApprove: true, ...over });

/** Gina, seated, in on a link that lets her approve. */
async function seated() {
  const w = await requested();
  const link = await linkTo(w);
  const browser = new Browser();
  expect((await browser.enter(link.token, GINA)).statusCode).toBe(200);
  return { ...w, link, browser };
}
async function verified() {
  const s = await seated();
  expect((await ask(s.browser, s.link.token)).statusCode).toBe(202);
  const { code } = guestCodes.at(-1)!;
  expect((await confirm(s.browser, s.link.token, code)).statusCode).toBe(200);
  return s;
}

describe("asking for a code", () => {
  it("sends six digits to the address, keeps only an argon2id hash, and answers 202", async () => {
    const { link, browser } = await seated();
    const asked = await ask(browser, link.token);
    expect([asked.statusCode, asked.json()]).toEqual([202, { sent: true }]);
    expect(guestCodes).toHaveLength(1);
    const mail = guestCodes[0]!;
    expect(mail).toMatchObject({ to: GINA.email, workspaceId: "a" });
    expect(mail.code).toMatch(/^\d{6}$/);

    const session = await sessionOf(link.id);
    expect(session.otpHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(session).toMatchObject({ verifiedAt: null, otpAttempts: 0, otpSends: 1 });
    expect(Math.abs(session.otpExpiresAt!.getTime() - Date.now() - 600_000)).toBeLessThan(30_000);

    const [delivery] = await handle.db.select().from(emailDeliveries).where(eq(emailDeliveries.id, mail.deliveryId));
    expect(delivery).toMatchObject({
      workspaceId: "a", shareLinkId: link.id, eventId: null, template: "guest_code", recipientKind: "email", recipient: GINA.email, status: "pending",
    });
  });

  it("needs a session of this link", async () => {
    const w = await requested();
    const [link, other] = [await linkTo(w), await linkTo(w)];
    const browser = new Browser();
    expect(codeOf(await ask(browser, link.token))).toEqual([401, "GUEST_SESSION_REQUIRED"]);
    expect(codeOf(await confirm(browser, link.token, "123456"))).toEqual([401, "GUEST_SESSION_REQUIRED"]);
    await browser.enter(other.token, GINA);
    expect(codeOf(await ask(browser, link.token))).toEqual([401, "GUEST_SESSION_REQUIRED"]);
    expect(codeOf(await ask(browser, "unknown"))).toEqual([404, "SHARE_LINK_NOT_FOUND"]);
    expect(guestCodes).toEqual([]);
  });

  it("answers the same for an address without a seat, and sends to it too", async () => {
    const w = await requested();
    const link = await linkTo(w);
    const answers = [];
    for (const email of [GINA.email, "stranger@client.test"]) {
      const browser = new Browser();
      await browser.enter(link.token, { name: "Someone", email });
      const asked = await ask(browser, link.token);
      answers.push([asked.statusCode, asked.body, Object.keys(asked.headers).sort()]);
    }
    expect(answers[1]).toEqual(answers[0]);
    expect(guestCodes.map((mail) => mail.to)).toEqual([GINA.email, "stranger@client.test"]);
  });

  it("sends one code a minute and five a day to one session", async () => {
    const { link, browser } = await seated();
    expect((await ask(browser, link.token)).statusCode).toBe(202);
    const soon = await ask(browser, link.token);
    expect(codeOf(soon)).toEqual([429, "CODE_RATE_LIMITED"]);
    expect(Number(soon.headers["retry-after"])).toBeGreaterThan(50);
    expect(Number(soon.headers["retry-after"])).toBeLessThanOrEqual(60);
    for (let sends = 2; sends <= 5; sends++) {
      await setSession(link.id, { otpLastSentAt: ago(61) });
      expect((await ask(browser, link.token)).statusCode, `send ${sends}`).toBe(202);
    }
    await setSession(link.id, { otpLastSentAt: ago(3600) });
    expect(codeOf(await ask(browser, link.token))).toEqual([429, "CODE_RATE_LIMITED"]);
    expect(guestCodes).toHaveLength(5);

    await setSession(link.id, { otpLastSentAt: ago(24 * 3600 + 60) });
    expect((await ask(browser, link.token)).statusCode).toBe(202);
    expect(await sessionOf(link.id)).toMatchObject({ otpSends: 1 });
  });

  it("sends ten an hour to one address on one link, however many sessions ask", async () => {
    const w = await requested();
    const link = await linkTo(w);
    for (let n = 0; n < 10; n++) {
      const browser = new Browser();
      await browser.enter(link.token, GINA);
      expect((await ask(browser, link.token)).statusCode, `session ${n}`).toBe(202);
    }
    const browser = new Browser();
    await browser.enter(link.token, GINA);
    expect(codeOf(await ask(browser, link.token))).toEqual([429, "CODE_RATE_LIMITED"]);
    // Another address, and another link, have their own.
    await browser.enter(link.token, { name: "Omar", email: "omar@client.test" });
    expect((await ask(browser, link.token)).statusCode).toBe(202);
    expect(guestCodes).toHaveLength(11);
  });

  it("counts them exactly when two sessions of one address ask at once", async () => {
    const w = await requested();
    const link = await linkTo(w);
    const enter = async () => {
      const browser = new Browser();
      await browser.enter(link.token, GINA);
      return browser;
    };
    for (let n = 0; n < 9; n++) expect((await ask(await enter(), link.token)).statusCode).toBe(202);
    const [one, two] = [await enter(), await enter()];
    const [identity] = await handle.db.select().from(guestIdentities).where(eq(guestIdentities.shareLinkId, link.id));
    const both = await inOrder({ table: "guest_identities", id: identity!.id }, () => ask(one, link.token), () => ask(two, link.token));
    expect(both.map(codeOf)).toEqual([[202, undefined], [429, "CODE_RATE_LIMITED"]]);
    expect(guestCodes).toHaveLength(10);
  });

  it("says when the next one may be sent, and does not call an hour a minute", async () => {
    const { link, browser } = await seated();
    await ask(browser, link.token);
    const [first] = await handle.db.select().from(emailDeliveries).where(eq(emailDeliveries.shareLinkId, link.id));
    await handle.db.update(emailDeliveries).set({ createdAt: ago(3000) }).where(eq(emailDeliveries.id, first!.id));
    await handle.db.insert(emailDeliveries).values(
      Array.from({ length: 9 }, () => ({ ...first!, id: randomUUID(), createdAt: ago(100) })),
    );
    await setSession(link.id, { otpLastSentAt: ago(61) });
    const refused = await ask(browser, link.token);
    expect(refused.json()).toMatchObject({ code: "CODE_RATE_LIMITED", message: "Too many codes were sent. Try again later." });
    // The oldest of the ten leaves the hour in ten minutes.
    expect(Math.abs(Number(refused.headers["retry-after"]) - 600)).toBeLessThan(30);
  });

  it("counts nothing when the mail could not be handed over, however often, and keeps what was counted", async () => {
    const { link, browser } = await seated();
    await ask(browser, link.token);
    const sentAt = ago(61);
    await setSession(link.id, { otpLastSentAt: sentAt, otpSends: 4 });
    const down = vi.spyOn(guestMail, "send").mockRejectedValue(new Error("queue down"));
    for (let n = 0; n < 6; n++) expect(codeOf(await ask(browser, link.token))).toEqual([503, "MAIL_UNAVAILABLE"]);
    down.mockRestore();
    expect(await sessionOf(link.id)).toMatchObject({ otpHash: null, otpSends: 4, otpLastSentAt: sentAt });
    expect(await handle.db.select().from(emailDeliveries).where(eq(emailDeliveries.shareLinkId, link.id))).toHaveLength(1);

    expect((await ask(browser, link.token)).statusCode).toBe(202);
    await setSession(link.id, { otpLastSentAt: ago(61) });
    expect(codeOf(await ask(browser, link.token))).toEqual([429, "CODE_RATE_LIMITED"]);
  });

  it("does not wait for ever for a queue that does not answer", async () => {
    const { link, browser } = await seated();
    const hangs = vi.spyOn(guestMail, "send").mockReturnValue(new Promise(() => undefined));
    expect(codeOf(await ask(browser, link.token))).toEqual([503, "MAIL_UNAVAILABLE"]);
    hangs.mockRestore();
    expect((await ask(browser, link.token)).statusCode).toBe(202);
  }, 20_000);
});

describe("entering the code", () => {
  it("verifies this session alone, once and for all, and shows it only to its owner", async () => {
    const { link, browser } = await seated();
    const other = new Browser();
    await other.enter(link.token, { name: "Someone else", email: GINA.email });
    expect((await browser.view(link.token)).json()).toMatchObject({ verification: { email: GINA.email, verified: false } });
    await ask(browser, link.token);
    const { code } = guestCodes.at(-1)!;

    // The same code in another session, of the same address, is worth nothing.
    expect(codeOf(await confirm(other, link.token, code))).toEqual([410, "CODE_EXPIRED"]);
    const confirmed = await confirm(browser, link.token, code);
    expect([confirmed.statusCode, confirmed.json()]).toEqual([200, { verification: { email: GINA.email, verified: true } }]);

    expect((await browser.view(link.token)).json()).toMatchObject({ verification: { email: GINA.email, verified: true } });
    expect((await other.view(link.token)).json()).toMatchObject({ verification: { email: GINA.email, verified: false } });
    expect((await new Browser().view(link.token)).json()).not.toHaveProperty("verification");

    const sessions = await handle.db.select().from(guestSessions).where(eq(guestSessions.shareLinkId, link.id));
    expect(sessions.map((s) => [s.displayName, s.verifiedAt !== null, s.otpHash]).sort()).toEqual([["Gina", true, null], ["Someone else", false, null]]);
    const [identity] = await handle.db.select().from(guestIdentities).where(eq(guestIdentities.shareLinkId, link.id));
    expect(identity!.verifiedAt).toBeNull();
    const audits = await handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, "guest.verified"), eq(auditLogs.targetId, identity!.id)));
    expect(audits).toMatchObject([{ actorUserId: null, targetType: "guest", metadata: { shareLinkId: link.id } }]);

    // Said again, or asked again: already done, and no second mail.
    expect((await confirm(browser, link.token, code)).statusCode).toBe(200);
    expect((await ask(browser, link.token)).statusCode).toBe(202);
    expect(guestCodes).toHaveLength(1);
  });

  it("counts wrong codes, and the fifth kills the code", async () => {
    const { link, browser } = await seated();
    await ask(browser, link.token);
    const { code } = guestCodes.at(-1)!;
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(codeOf(await confirm(browser, link.token, wrong(code))), `attempt ${attempt}`).toEqual([422, "CODE_INVALID"]);
    }
    expect(codeOf(await confirm(browser, link.token, wrong(code)))).toEqual([429, "CODE_LOCKED"]);
    expect(codeOf(await confirm(browser, link.token, code))).toEqual([429, "CODE_LOCKED"]);
    expect(await sessionOf(link.id)).toMatchObject({ otpAttempts: 5, verifiedAt: null });

    await setSession(link.id, { otpLastSentAt: ago(61) });
    await ask(browser, link.token);
    expect(codeOf(await confirm(browser, link.token, guestCodes.at(-1)!.code))).toEqual([200, undefined]);
  });

  it("refuses an old code, and one that is not six digits", async () => {
    const { link, browser } = await seated();
    await ask(browser, link.token);
    const { code } = guestCodes.at(-1)!;
    await setSession(link.id, { otpExpiresAt: ago(1) });
    expect(codeOf(await confirm(browser, link.token, code))).toEqual([410, "CODE_EXPIRED"]);
    for (const bad of ["", "12345", "1234567", "12345a", "１２３４５６"]) expect((await confirm(browser, link.token, bad)).statusCode, bad).toBe(400);
  });
});

describe("deciding as a guest", () => {
  it("records the decision under the guest's own name and answers without the inside of it", async () => {
    const s = await verified();
    const decided = await decide(s.browser, s.link.token, s.requestId);
    expect([decided.statusCode, decided.json()]).toEqual([201, { version: { id: s.versionId, reviewStatus: "approved" } }]);
    expect(await decisionsOf(s.requestId)).toMatchObject([{ decision: "approve", decidedByKind: "guest", guestName: "Gina" }]);
    expect(await requestRow(s.requestId)).toMatchObject({ status: "approved" });
    expect(await versionRow(s.versionId)).toMatchObject({ reviewStatus: "approved" });
  });

  it("replays to the session that asked, and to no other with the same address", async () => {
    const s = await verified();
    const key = randomUUID();
    const decided = await decide(s.browser, s.link.token, s.requestId, { decision: "approve" }, key);
    expect((await decide(s.browser, s.link.token, s.requestId, { decision: "approve" }, key)).body).toBe(decided.body);
    const other = new Browser();
    await other.enter(s.link.token, { name: "Someone else", email: GINA.email });
    expect(codeOf(await decide(other, s.link.token, s.requestId, { decision: "approve" }, key))).toEqual([409, "REQUEST_CLOSED"]);
    expect(await decisionsOf(s.requestId)).toHaveLength(1);
  });

  it("asks for a reason before changes, or a comment written in this link", async () => {
    const s = await verified();
    expect(codeOf(await decide(s.browser, s.link.token, s.requestId, { decision: "request_changes" }))).toEqual([422, "REASON_REQUIRED"]);
    expect((await s.browser.comment(s.link.token, s.versionId, "The logo")).statusCode).toBe(201);
    expect((await decide(s.browser, s.link.token, s.requestId, { decision: "request_changes" })).json()).toEqual({
      version: { id: s.versionId, reviewStatus: "changes_requested" },
    });
  });

  const LINKS = [true, false].flatMap((canComment) => [true, false].flatMap((canApprove) => [true, false].map((canDownload) => ({ canComment, canApprove, canDownload }))));
  const SESSIONS = ["none", "named", "verified", "verified elsewhere", "revoked"] as const;
  const SEATS = ["none", "pending", "decided", "ineligible"] as const;

  /** Written from B6-PLAN §3, sharing nothing with the rules. */
  function expected(link: (typeof LINKS)[number], session: (typeof SESSIONS)[number], seat: (typeof SEATS)[number]) {
    const anonymous = session === "none" || session === "revoked";
    const say = (allowed: boolean) => (anonymous ? [401, "GUEST_SESSION_REQUIRED"] : allowed ? [201] : [403, "link_permission"]);
    const decision = anonymous
      ? [401, "GUEST_SESSION_REQUIRED"]
      : !link.canApprove
        ? [403, "link_permission"]
        : session !== "verified"
          ? [403, "email_unverified"]
          : seat === "none" || seat === "ineligible"
            ? [403, "not_assigned_reviewer"]
            : seat === "decided"
              ? [409, "state"]
              : [201];
    return { comment: say(link.canComment), download: link.canDownload ? [200] : [403, "link_permission"], decision };
  }

  it.each(SEATS)("with a seat that is %s: `_perm` says what the commands answer, for every link and session", async (seat) => {
    const reviewers = [{ guestEmail: "omar@client.test" }, ...(seat === "none" ? [] : [{ guestEmail: GINA.email }])];
    const make = async () => {
      const w = await requested(reviewers);
      await handle.db.update(versions).set({ clientDownloadEnabled: true, originalKey: `workspaces/a/uploads/${w.versionId}/original` }).where(eq(versions.id, w.versionId));
      const state = { decided: "approved", ineligible: "ineligible" } as const;
      if (seat in state) {
        await handle.db
          .update(reviewRequestReviewers)
          .set({ state: state[seat as keyof typeof state] })
          .where(and(eq(reviewRequestReviewers.requestId, w.requestId), eq(reviewRequestReviewers.guestEmail, GINA.email)));
      }
      return w;
    };
    const shared = await make();
    for (const permissions of LINKS) {
      for (const session of SESSIONS) {
        const label = JSON.stringify({ permissions, session, seat });
        const want = expected(permissions, session, seat);
        const w = want.decision[0] === 201 ? await make() : shared;
        const link = await linkTo(w, permissions);
        const browser = new Browser();
        if (session !== "none") await browser.enter(link.token, GINA);
        if (session === "verified") await setSession(link.id, { verifiedAt: new Date() });
        if (session === "revoked") await setSession(link.id, { verifiedAt: new Date(), revokedAt: new Date() });
        if (session === "verified elsewhere") {
          await setSession(link.id, { verifiedAt: new Date() });
          await browser.enter(link.token, GINA);
        }
        const view = (await browser.view(link.token)).json() as { versions: { id: string; _perm: { actions: string[]; denied?: object } }[] };
        const { actions } = view.versions.find((v) => v.id === w.versionId)!._perm;

        const comment = await browser.comment(link.token, w.versionId);
        const download = await browser.send("GET", `${base(link.token)}/versions/${w.versionId}/download`);
        const decision = await decide(browser, link.token, w.requestId);
        expect(answer(comment), `comment ${label}`).toEqual(want.comment);
        // Storage is not reachable here; being asked for it is the permission.
        expect(download.statusCode < 400 || download.statusCode === 500, `download ${label}`).toBe(want.download[0] === 200);
        expect(answer(decision), `decide ${label}`).toEqual(want.decision);

        expect(actions.includes("comment"), `_perm comment ${label}`).toBe(want.comment[0] === 201);
        expect(actions.includes("download"), `_perm download ${label}`).toBe(want.download[0] === 200);
        for (const action of ["approve", "request_changes"]) expect(actions.includes(action), `_perm ${action} ${label}`).toBe(want.decision[0] === 201);
        for (const never of ["comment_internal", "resolve", "share_link_create", "set_client_visible"]) expect(actions).not.toContain(never);
      }
    }
  }, 60_000);
});

describe("what a guest can learn", () => {
  const SECRETS = ["omar@client.test", "Omar", "Stay inside", "pm2", "not_assigned_reviewer"];

  it("nothing about who else was invited, in any answer", async () => {
    const w = await requested([{ guestEmail: GINA.email }, { guestEmail: "omar@client.test" }]);
    const link = await linkTo(w);
    const omar = new Browser();
    await omar.enter(link.token, { name: "Omar", email: "omar@client.test" });
    expect((await as("pm", "POST", `/videos/versions/${w.versionId}/comments`, { body: "Stay inside", frame: null })).statusCode).toBe(201);

    const gina = new Browser();
    const answers = [await gina.enter(link.token, GINA), await gina.view(link.token), await gina.comment(link.token, w.versionId)];
    answers.push(await ask(gina, link.token), await decide(gina, link.token, w.requestId));
    const { code } = guestCodes.at(-1)!;
    answers.push(await confirm(gina, link.token, wrong(code)), await confirm(gina, link.token, code), await gina.view(link.token));
    answers.push(await decide(gina, link.token, w.requestId), await decide(gina, link.token, w.requestId));
    expect(answers.map((a) => a.statusCode)).toEqual([200, 200, 201, 202, 403, 422, 200, 200, 201, 409]);
    for (const [at, { body }] of answers.entries()) for (const secret of SECRETS) expect(body, `answer ${at}`).not.toContain(secret);
  });

  it("not even whether the address they typed is a reviewer, before they prove it is theirs", async () => {
    const w = await requested();
    const link = await linkTo(w);
    const answers = [];
    for (const email of [GINA.email, "stranger@client.test"]) {
      const browser = new Browser();
      await browser.enter(link.token, { name: "Someone", email });
      const refused = await decide(browser, link.token, w.requestId);
      const view = (await browser.view(link.token)).json() as { versions: { _perm: object }[] };
      answers.push([refused.statusCode, refused.body, view.versions[0]!._perm]);
    }
    expect(answers[1]).toEqual(answers[0]);
  });

  it("and the code is in no table, event or registry answer", async () => {
    const s = await seated();
    await ask(s.browser, s.link.token);
    const { code } = guestCodes.at(-1)!;
    const { rows } = await handle.pool.query<{ hit: string }>(
      `SELECT 'email_deliveries' AS hit FROM email_deliveries x WHERE x::text LIKE $1
       UNION ALL SELECT 'outbox_events' FROM outbox_events x WHERE x.payload::text ~ $2
       UNION ALL SELECT 'audit_logs' FROM audit_logs x WHERE x.metadata::text ~ $2
       UNION ALL SELECT 'guest_sessions' FROM guest_sessions x WHERE x.otp_hash = $3`,
      [`%,${code},%`, `"${code}"`, code],
    );
    expect(rows).toEqual([]);
    expect(await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, s.link.id))).toEqual([]);
    expect((await as("pm", "GET", "/share-links")).body).not.toContain(code);
  });
});

describe("races", () => {
  const FIRST = [["the guest", true], ["the studio", false]] as const;
  /** Both wait for the link's row; whoever `guestFirst` names goes first. */
  async function against<T>(guestFirst: boolean, studio: (s: Awaited<ReturnType<typeof verified>>) => PromiseLike<T>) {
    const s = await verified();
    const guest = () => decide(s.browser, s.link.token, s.requestId);
    const held = { table: "share_links", id: s.link.id } as const;
    if (guestFirst) {
      const [decided, done] = await inOrder(held, guest, () => studio(s));
      return { s, decided, done };
    }
    const [done, decided] = await inOrder(held, () => studio(s), guest);
    return { s, decided, done };
  }

  it.each(FIRST)("a decision and a revoke, %s first", async (_who, guestFirst) => {
    const { s, decided, done } = await against(guestFirst, (s) => as("pm", "DELETE", `/share-links/${s.link.id}`, { expectedRowVersion: 0 }));
    expect(done.statusCode, done.body).toBe(200);
    expect(codeOf(decided)).toEqual(guestFirst ? [201, undefined] : [404, "SHARE_LINK_NOT_FOUND"]);
    expect(await decisionsOf(s.requestId)).toHaveLength(guestFirst ? 1 : 0);
    expect((await requestRow(s.requestId)).status).toBe(guestFirst ? "approved" : "open");
    expect((await sessionOf(s.link.id)).revokedAt).not.toBeNull();
  });

  it.each(FIRST)("a decision and an expiry that is moved to the past, %s first", async (_who, guestFirst) => {
    const { s, decided } = await against(guestFirst, (s) =>
      handle.db.update(shareLinks).set({ expiresAt: ago(1) }).where(eq(shareLinks.id, s.link.id)).execute());
    expect(codeOf(decided)).toEqual(guestFirst ? [201, undefined] : [410, "SHARE_LINK_EXPIRED"]);
    expect(await decisionsOf(s.requestId)).toHaveLength(guestFirst ? 1 : 0);
  });

  it.each(FIRST)("a decision and a link that no longer lets anyone approve, %s first", async (_who, guestFirst) => {
    const { s, decided } = await against(guestFirst, (s) =>
      handle.db.update(shareLinks).set({ canApprove: false }).where(eq(shareLinks.id, s.link.id)).execute());
    expect(answer(decided)).toEqual(guestFirst ? [201] : [403, "link_permission"]);
    expect(await decisionsOf(s.requestId)).toHaveLength(guestFirst ? 1 : 0);
  });

  it.each(FIRST)("a decision and a session that is ended, %s first", async (_who, guestFirst) => {
    const s = await verified();
    const { id } = await sessionOf(s.link.id);
    const end = () => handle.db.update(guestSessions).set({ revokedAt: new Date() }).where(eq(guestSessions.id, id)).execute();
    const guest = () => decide(s.browser, s.link.token, s.requestId);
    const held = { table: "guest_sessions", id } as const;
    const decided = guestFirst ? (await inOrder(held, guest, end))[0] : (await inOrder(held, end, guest))[1];
    expect(codeOf(decided)).toEqual(guestFirst ? [201, undefined] : [401, "GUEST_SESSION_REQUIRED"]);
    expect(await decisionsOf(s.requestId)).toHaveLength(guestFirst ? 1 : 0);
  });

  it("two wrong codes at once on the last attempt end at five, and the code is dead", async () => {
    const { link, browser } = await seated();
    await ask(browser, link.token);
    const { code } = guestCodes.at(-1)!;
    await setSession(link.id, { otpAttempts: 4 });
    const { id } = await sessionOf(link.id);
    const guess = () => confirm(browser, link.token, wrong(code));
    const both = await inOrder({ table: "guest_sessions", id }, guess, guess);
    expect(both.map(codeOf)).toEqual([[429, "CODE_LOCKED"], [429, "CODE_LOCKED"]]);
    expect(await sessionOf(link.id)).toMatchObject({ otpAttempts: 5 });
    expect(codeOf(await confirm(browser, link.token, code))).toEqual([429, "CODE_LOCKED"]);
  });

  it.each([["the code", true], ["the resend", false]])("the right code and a resend, %s first", async (_what, codeFirst) => {
    const { link, browser } = await seated();
    await ask(browser, link.token);
    const old = guestCodes.at(-1)!.code;
    await setSession(link.id, { otpLastSentAt: ago(61) });
    const { id } = await sessionOf(link.id);
    const [enter, resend] = [() => confirm(browser, link.token, old), () => ask(browser, link.token)];
    const held = { table: "guest_sessions", id } as const;
    if (codeFirst) {
      const [entered, resent] = await inOrder(held, enter, resend);
      expect([entered.statusCode, resent.statusCode]).toEqual([200, 202]);
      expect(guestCodes).toHaveLength(1);
      expect((await sessionOf(link.id)).verifiedAt).not.toBeNull();
      return;
    }
    const [resent, entered] = await inOrder(held, resend, enter);
    const fresh = guestCodes.at(-1)!.code;
    expect(resent.statusCode).toBe(202);
    if (fresh !== old) expect(codeOf(entered)).toEqual([422, "CODE_INVALID"]);
    expect((await confirm(browser, link.token, fresh)).statusCode).toBe(200);
  });

  it.each(FIRST)("a decision and a delete of the video, %s first: the delete is refused and nothing deadlocks", async (_who, guestFirst) => {
    // At the command: the route refuses work with a review before it takes a lock.
    const repo = createRepository(handle.db).systemScope("a", "test");
    const { s, decided, done } = await against(guestFirst, (s) =>
      deleteDeliverable(repo, { deliverableId: s.deliverableId, notFound: () => new Error("gone"), audit: { actorUserId: null } }).catch((error: unknown) => error));
    expect(decided.statusCode, decided.body).toBe(201);
    expect(done).toMatchObject({ reason: "state" });
    expect((await versionRow(s.versionId)).reviewStatus).toBe("approved");
  });

  it.each(FIRST)("a decision and a delete of the only version, %s first: nothing deadlocks", async (_who, guestFirst) => {
    const repo = createRepository(handle.db).systemScope("a", "test");
    const { decided, done } = await against(guestFirst, async (s) => {
      const [version, deliverable] = [await versionRow(s.versionId), await deliverableRow(s.deliverableId)];
      return deleteVersion(repo, { version, deliverable, assertLast: () => undefined, audit: { actorUserId: null } }).catch((error: unknown) => error);
    });
    expect(decided.statusCode, decided.body).toBe(201);
    expect(done).toMatchObject({ reason: "state" });
  });

  it.each(FIRST)("a decision through a folder's link and a move out of that folder, %s first", async (_who, guestFirst) => {
    const w = await requested();
    const folderName = `Folder ${w.deliverableId}`;
    await handle.db.update(deliverables).set({ folderName }).where(eq(deliverables.id, w.deliverableId));
    const link = await linkTo(w, { scopeType: "folder", deliverableId: null, projectId: "project-a", folderName });
    const browser = new Browser();
    await browser.enter(link.token, GINA);
    await setSession(link.id, { verifiedAt: new Date() });
    const guest = () => decide(browser, link.token, w.requestId);
    const move = () => handle.db.update(deliverables).set({ folderName: null }).where(eq(deliverables.id, w.deliverableId)).execute();
    const held = { table: "deliverables", id: w.deliverableId } as const;
    const decided = guestFirst ? (await inOrder(held, guest, move))[0] : (await inOrder(held, move, guest))[1];
    expect(decided.statusCode, decided.body).toBe(guestFirst ? 201 : 404);
    expect(await decisionsOf(w.requestId)).toHaveLength(guestFirst ? 1 : 0);
  });

  it.each(FIRST)("a paid approval and a delete of the project, %s first: nothing deadlocks", async (_who, guestFirst) => {
    const rate = { rateMode: "per_deliverable" as const, rateCents: 5000 };
    await handle.db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, "a"));
    await handle.db
      .insert(editorCompensationProfiles)
      .values({ id: randomUUID(), workspaceId: "a", userId: ids.editor, ...rate })
      .onConflictDoUpdate({ target: [editorCompensationProfiles.workspaceId, editorCompensationProfiles.userId], set: rate });
    const { s, decided, done } = await against(guestFirst, async (s) => {
      await handle.db.update(deliverables).set({ payableEditorId: ids.editor }).where(eq(deliverables.id, s.deliverableId));
      return as("pm", "DELETE", "/projects/project-a");
    });
    expect(decided.statusCode, decided.body).toBe(201);
    expect(done.statusCode, done.body).toBe(409);
    const paid = await handle.db.select().from(editorLedgerEntries).where(eq(editorLedgerEntries.deliverableId, s.deliverableId));
    expect(paid).toMatchObject([{ projectId: "project-a", amountCents: 5000, editorUserId: ids.editor }]);
  });
});

describe("revoking a link", () => {
  it("ends every session of it in the same step, and every door answers 404 from then on", async () => {
    const s = await verified();
    const other = new Browser();
    await other.enter(s.link.token, { name: "Omar", email: "omar@client.test" });
    const elsewhere = await linkTo(s);
    const outsider = new Browser();
    await outsider.enter(elsewhere.token, GINA);

    expect((await as("pm", "DELETE", `/share-links/${s.link.id}`, { expectedRowVersion: 0 })).statusCode).toBe(200);
    const sessions = await handle.db.select().from(guestSessions).where(eq(guestSessions.shareLinkId, s.link.id));
    const [link] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, s.link.id));
    expect(sessions).toHaveLength(2);
    for (const session of sessions) expect(session.revokedAt).toEqual(link!.revokedAt);
    expect((await sessionOf(elsewhere.id)).revokedAt).toBeNull();

    const at = base(s.link.token);
    const doors = {
      view: await s.browser.view(s.link.token),
      master: await s.browser.send("GET", `${at}/hls/${s.versionId}/master.m3u8`),
      variant: await s.browser.send("GET", `${at}/hls/${s.versionId}/720p.m3u8`),
      comment: await s.browser.comment(s.link.token, s.versionId),
      download: await s.browser.send("GET", `${at}/versions/${s.versionId}/download`),
      code: await ask(s.browser, s.link.token),
      confirm: await confirm(s.browser, s.link.token, "123456"),
      decide: await decide(s.browser, s.link.token, s.requestId),
      enter: await s.browser.enter(s.link.token, GINA),
    };
    for (const [door, response] of Object.entries(doors)) expect(codeOf(response), door).toEqual([404, "SHARE_LINK_NOT_FOUND"]);
    // The request waits for the studio: nobody decided it by revoking.
    expect((await requestRow(s.requestId)).status).toBe("open");
  });

  it.each([["the entry", true], ["the revoke", false]])("leaves no live session behind when someone enters at the same time, %s first", async (_what, entryFirst) => {
    const w = await requested();
    const link = await linkTo(w);
    const enter = () => new Browser().enter(link.token, GINA);
    const revoke = () => as("pm", "DELETE", `/share-links/${link.id}`, { expectedRowVersion: 0 });
    const held = { table: "share_links", id: link.id } as const;
    const [entered, revoked] = entryFirst ? await inOrder(held, enter, revoke) : (await inOrder(held, revoke, enter)).reverse();
    expect(revoked!.statusCode).toBe(200);
    expect(entered!.statusCode).toBe(entryFirst ? 200 : 404);
    const live = (await handle.db.select().from(guestSessions).where(eq(guestSessions.shareLinkId, link.id))).filter((row) => row.revokedAt === null);
    expect(live).toEqual([]);
  });
});

describe("a locked workspace", () => {
  it("takes no decision from anyone and no comment from a guest, and does not tell them why in words of money", async () => {
    const s = await verified();
    const staffRequest = await open(await world(), "pm", { stage: "internal", reviewers: [{ userId: ids.owner }] });
    await handle.db.update(workspaces).set({ status: "read_only", lockSource: "overdue" }).where(eq(workspaces.id, "a"));
    try {
      const refused = [await s.browser.comment(s.link.token, s.versionId), await decide(s.browser, s.link.token, s.requestId)];
      for (const response of refused) {
        expect(answer(response)).toEqual([403, "read_only"]);
        expect(response.body).not.toMatch(/bill|invoice|pay|overdue|grace|money/i);
      }
      expect(await decisionsOf(s.requestId)).toEqual([]);
      const { rowVersion: expectedRowVersion } = await requestRow(staffRequest);
      const staff = [
        await as("owner", "POST", `/review-requests/${staffRequest}/decisions`, { decision: "approve" }),
        await as("pm", "POST", `/review-requests/${staffRequest}/cancel`, { expectedRowVersion }),
        await as("pm", "PATCH", `/review-requests/${staffRequest}/reviewers`, { add: [{ userId: ids.pm }], expectedRowVersion }),
      ];
      expect(staff.map(answer)).toEqual(Array(3).fill([403, "read_only"]));
      expect(await requestRow(staffRequest)).toMatchObject({ status: "open", rowVersion: expectedRowVersion });
      expect(await decisionsOf(staffRequest)).toEqual([]);
      // They may still come in and look.
      const other = new Browser();
      expect((await other.enter(s.link.token, { name: "Late", email: "late@client.test" })).statusCode).toBe(200);
      expect((await other.view(s.link.token)).statusCode).toBe(200);
      expect((await ask(other, s.link.token)).statusCode).toBe(202);
      expect((await confirm(other, s.link.token, guestCodes.at(-1)!.code)).statusCode).toBe(200);
    } finally {
      await handle.db.update(workspaces).set({ status: "active", lockSource: null }).where(eq(workspaces.id, "a"));
    }
  });
});

describe("what the share page says its visitor may do", () => {
  type Page = { canComment: boolean; canDecide: boolean; versions: object[] };
  const rights = async (browser: Browser, token: string) => {
    const page = await browser.view(token);
    expect(page.statusCode, page.body).toBe(200);
    const { canComment, canDecide } = page.json() as Page;
    return { canComment, canDecide };
  };
  const LINKS: [string, Partial<typeof shareLinks.$inferInsert>, { canComment: boolean; canDecide: boolean }][] = [
    ["both", { canComment: true, canApprove: true }, { canComment: true, canDecide: true }],
    ["comments only", { canComment: true, canApprove: false }, { canComment: true, canDecide: false }],
    ["decisions only", { canComment: false, canApprove: true }, { canComment: false, canDecide: true }],
    ["view only", { canComment: false, canApprove: false }, { canComment: false, canDecide: false }],
    ["a presentation, whatever its boxes say", { mode: "presentation", canComment: true, canApprove: true }, { canComment: false, canDecide: false }],
  ];

  it.each(LINKS)("%s: before and after they give a name", async (_name, over, expected) => {
    const link = await linkTo(await requested(), over);
    const browser = new Browser();
    expect(await rights(browser, link.token)).toEqual(expected);
    await browser.enter(link.token, GINA);
    expect(await rights(browser, link.token)).toEqual(expected);
  });

  it("agrees with the comment route: true is accepted, false is refused", async () => {
    for (const [name, over, { canComment }] of LINKS) {
      const w = await requested();
      const link = await linkTo(w, over);
      const browser = new Browser();
      await browser.enter(link.token, GINA);
      expect((await browser.comment(link.token, w.versionId)).statusCode, name).toBe(canComment ? 201 : 403);
    }
  });

  it("is no to both while there is no version for the client, or the workspace takes no changes", async () => {
    const w = await requested();
    const link = await linkTo(w);
    const no = { canComment: false, canDecide: false };
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, w.versionId));
    expect(await rights(new Browser(), link.token)).toEqual(no);
    await handle.db.update(versions).set({ isClientVisible: true }).where(eq(versions.id, w.versionId));
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      const page = await new Browser().view(link.token);
      expect(page.json()).toMatchObject(no);
      expect(page.body).not.toMatch(/billing|invoice|overdue|locked/i);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
  });

  it("says nothing of a link before its passcode is given", async () => {
    const { token } = await linkTo(await requested(), { passcodeHash: "x", passcodeAlgo: "argon2id" });
    const page = await new Browser().view(token);
    expect(page.json()).toMatchObject({ requiresPasscode: true, versions: [], canComment: false, canDecide: false });
  });

  it("tells nobody who was asked: the same answer with a seat, without one, and with no request open", async () => {
    const w = await requested();
    const [link, idle] = [await linkTo(w), await linkTo(await world())];
    const answers = [];
    for (const [token, email] of [[link.token, GINA.email], [link.token, "stranger@client.test"], [idle.token, GINA.email]] as const) {
      const browser = new Browser();
      await browser.enter(token, { name: "Someone", email });
      answers.push(await rights(browser, token));
      if (email !== GINA.email) expect((await browser.view(token)).body).not.toContain(GINA.email);
    }
    expect(answers).toEqual(Array(3).fill({ canComment: true, canDecide: true }));
  });

  it("gives a view-only link two noes, and nothing of a seat, someone invited or another guest", async () => {
    const w = await requested([{ guestEmail: GINA.email }, { guestEmail: "second@client.test" }]);
    const { token } = await linkTo(w, { canComment: false, canApprove: false });
    await new Browser().enter(token, { name: "Olga Other", email: "olga@client.test" });
    const browser = new Browser();
    for (const named of [false, true]) {
      if (named) await browser.enter(token, { name: "Sam", email: "stranger@client.test" });
      const page = await browser.view(token);
      expect(page.json()).toMatchObject({ canComment: false, canDecide: false, workspaceStatus: "active" });
      expect(page.body).not.toMatch(/seat|reviewer|invit|guestEmail|gina|second@|olga/i);
    }
  });

  it("says whether the workspace takes changes, and never that a bill is late", async () => {
    const { token } = await linkTo(await requested());
    const locked = await linkTo(await requested(), { passcodeHash: "x", passcodeAlgo: "argon2id" });
    const setStatus = (status: "active" | "past_due" | "read_only") => handle.db.update(workspaces).set({ status }).where(eq(workspaces.id, "a"));
    try {
      for (const [status, shown] of [["active", "active"], ["past_due", "active"], ["read_only", "read_only"]] as const) {
        await setStatus(status);
        for (const link of [token, locked.token]) {
          const page = await new Browser().view(link);
          expect([status, (page.json() as { workspaceStatus?: string }).workspaceStatus]).toEqual([status, shown]);
          expect(page.body).not.toMatch(/past.?due|billing|invoice|overdue/i);
        }
      }
    } finally {
      await setStatus("active");
    }
  });

  it("changes nothing else of a view-only link's answer", async () => {
    const w = await requested();
    const { token } = await linkTo(w, { canComment: false, canApprove: false });
    const names = new Map<string, string>();
    const steady = (body: string) =>
      body
        .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => names.get(id) ?? names.set(id, `id-${names.size}`).get(id)!)
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME");
    const browser = new Browser();
    const shown = async () => steady((await browser.view(token)).body.replace(',"canComment":false,"canDecide":false,"workspaceStatus":"active"}', "}"));
    const unnamed = await shown();
    await browser.enter(token, GINA);
    // Recorded before the three fields were added.
    expect([unnamed, await shown()]).toMatchInlineSnapshot(`
      [
        "{"workspaceName":"Aurora","scope":"video","mode":"review","requiresPasscode":false,"requiresGuestEntry":true,"guest":null,"deliverables":[{"id":"id-0","projectId":"project-a","name":"Hero","folderName":null,"status":"awaiting_review","deliveredAt":null,"versionCount":1,"currentVersion":{"id":"id-1","versionNumber":1,"reviewStatus":"awaiting_review"},"_perm":{"actions":["view"],"rowVersion":1}}],"versions":[{"id":"id-1","deliverableId":"id-0","versionNumber":1,"processingStatus":"ready","reviewStatus":"awaiting_review","durationFrames":null,"fpsNum":null,"fpsDen":null,"width":null,"height":null,"createdAt":"TIME","posterUrl":null,"openRequest":{"id":"id-2","versionId":"id-1","stage":"client","status":"open","message":null,"dueAt":null,"requestedBy":{"name":"pm","role":"project_manager"}},"_perm":{"actions":["view"],"rowVersion":1}}],"comments":[],"nextCursor":null}",
        "{"workspaceName":"Aurora","scope":"video","mode":"review","requiresPasscode":false,"requiresGuestEntry":false,"guest":{"name":"Gina","email":"gina@client.test"},"verification":{"email":"gina@client.test","verified":false},"deliverables":[{"id":"id-0","projectId":"project-a","name":"Hero","folderName":null,"status":"awaiting_review","deliveredAt":null,"versionCount":1,"currentVersion":{"id":"id-1","versionNumber":1,"reviewStatus":"awaiting_review"},"_perm":{"actions":["view"],"rowVersion":1}}],"versions":[{"id":"id-1","deliverableId":"id-0","versionNumber":1,"processingStatus":"ready","reviewStatus":"awaiting_review","durationFrames":null,"fpsNum":null,"fpsDen":null,"width":null,"height":null,"createdAt":"TIME","posterUrl":null,"openRequest":{"id":"id-2","versionId":"id-1","stage":"client","status":"open","message":null,"dueAt":null,"requestedBy":{"name":"pm","role":"project_manager"}},"_perm":{"actions":["view"],"rowVersion":1}}],"comments":[],"nextCursor":null}",
      ]
    `);
  });
});

describe("deciding on a script", () => {
  /** Gina's code is entered on a video's link, and she has a seat on a script's review too. */
  async function alsoSeated() {
    const { link, browser } = await verified();
    const w = await scriptWorld();
    const requestId = await openOnScript(w, "pm", { stage: "client", reviewers: [{ guestEmail: GINA.email }], makeClientVisible: true });
    return { ...w, requestId, link, browser };
  }

  it("not by a link to a video, whoever holds it", async () => {
    const s = await alsoSeated();
    expect(answer(await decide(s.browser, s.link.token, s.requestId))).toEqual([404, "not_found"]);
    expect((await requestRow(s.requestId)).status).toBe("open");
  });

  // The routes are in script-outside.integration.test.ts; the command judges the link it locked all the same.
  it("by a link to that script and to no other", async () => {
    const s = await alsoSeated();
    const { id: sessionId, guestIdentityId } = await sessionOf(s.link.id);
    const deciding = () =>
      reviews.decide(createRepository(handle.db).systemScope("a", "test: a guest decides"), {
        requestId: s.requestId,
        decision: "approve",
        actor: { kind: "guest", workspaceId: "a", guestId: guestIdentityId!, email: GINA.email, emailVerified: true, shareLinkId: s.link.id },
        guestSessionId: sessionId,
        workspaceStatus: "active",
        audit: { actorUserId: null },
      });
    const point = (scriptId: string) =>
      handle.db.update(shareLinks).set({ scopeType: "script", deliverableId: null, scriptId }).where(eq(shareLinks.id, s.link.id));
    await expect(deciding()).rejects.toMatchObject({ statusCode: 404 });
    await point((await scriptWorld()).scriptId);
    await expect(deciding()).rejects.toMatchObject({ statusCode: 404 });
    expect(await decisionsOf(s.requestId)).toEqual([]);
    await point(s.scriptId);
    expect((await deciding()).version.reviewStatus).toBe("approved");
    expect((await scriptVersionRow(s.versionId)).reviewStatus).toBe("approved");
    expect(await decisionsOf(s.requestId)).toEqual([expect.objectContaining({ decidedByKind: "guest" })]);
  });
});
