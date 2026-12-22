/**
 * B6a: a guest session is a row behind a per-link cookie, and passcodes are
 * argon2id. Old SHA-256 passcodes work once more and are then rehashed.
 */
import { createHash, createHmac, randomUUID } from "node:crypto";
import { eq, guestSessions, shareLinks } from "@repo/db/testing";
import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, asOwnerA, handle, startHarness, stopHarness } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { guestCookie } from "./lib/guest-cookie.js";

beforeAll(startHarness, 60_000);
afterAll(stopHarness);

const WEEK_SECONDS = 7 * 24 * 60 * 60;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Keeps cookies as a browser does: by name and path, sent only under that path. */
class Browser {
  private readonly jar = new Map<string, { path: string; pair: string }>();
  static addresses = 0;

  constructor(private readonly ip = `10.1.0.${++Browser.addresses}`) {}

  async send(method: "GET" | "POST", url: string, payload?: object): Promise<LightMyRequestResponse> {
    const cookie = [...this.jar.values()]
      .filter(({ path }) => path === "/" || url === path || url.startsWith(`${path}/`))
      .map(({ pair }) => pair)
      .join("; ");
    const response = await app.inject({
      method,
      url,
      headers: { "x-forwarded-for": this.ip, ...(cookie ? { cookie } : {}) },
      ...(payload ? { payload } : {}),
    });
    for (const header of [response.headers["set-cookie"] ?? []].flat()) this.keep(header);
    return response;
  }

  keep(header: string) {
    const [pair, ...attributes] = header.split(";").map((part) => part.trim());
    const path = attributes.find((a) => a.startsWith("Path="))?.slice(5) ?? "/";
    this.jar.set(`${pair!.split("=")[0]}|${path}`, { path, pair: pair! });
  }

  enter(token: string, body: { name: string; email: string; passcode?: string }) {
    return this.send("POST", `/api/v1/share/${token}/guest`, body);
  }

  view(token: string) {
    return this.send("GET", `/api/v1/share/${token}`);
  }

  comment(token: string) {
    return this.send("POST", `/api/v1/share/${token}/versions/version-a/comments`, { body: "Trim it", frame: 0 });
  }
}

async function makeLink(over: Partial<typeof shareLinks.$inferInsert> = {}) {
  const id = randomUUID();
  const token = `token-${id}`;
  await handle.db.insert(shareLinks).values({
    id,
    workspaceId: "a",
    tokenHash: sha256(token),
    scopeType: "deliverable",
    mode: "review",
    deliverableId: "asset-a",
    canComment: true,
    ...over,
  });
  return { id, token };
}

const sessionsOf = (shareLinkId: string) =>
  handle.db.select().from(guestSessions).where(eq(guestSessions.shareLinkId, shareLinkId));
const linkRow = async (id: string) =>
  (await handle.db.select().from(shareLinks).where(eq(shareLinks.id, id)))[0]!;

describe("guest session cookie", () => {
  it("keeps two sessions for two links in one browser", async () => {
    const [one, two] = [await makeLink(), await makeLink()];
    const browser = new Browser();
    expect((await browser.enter(one.token, { name: "Sam One", email: "sam@client.test" })).statusCode).toBe(200);
    expect((await browser.enter(two.token, { name: "Sam Two", email: "sam2@client.test" })).statusCode).toBe(200);

    expect((await browser.view(one.token)).json()).toMatchObject({
      requiresGuestEntry: false,
      guest: { name: "Sam One", email: "sam@client.test" },
    });
    expect((await browser.view(two.token)).json()).toMatchObject({
      requiresGuestEntry: false,
      guest: { name: "Sam Two", email: "sam2@client.test" },
    });
    expect((await browser.comment(one.token)).statusCode).toBe(201);
    expect((await browser.comment(two.token)).statusCode).toBe(201);
  });

  it("is an opaque token scoped to its link, backed by an unverified row", async () => {
    const { id, token } = await makeLink();
    const before = Date.now();
    const entered = await new Browser().enter(token, { name: "Sam", email: "sam@client.test" });
    const header = String(entered.headers["set-cookie"]);
    const [pair, ...attributes] = header.split("; ");
    const [name, value] = pair!.split("=");

    expect(name).toBe(`cs_guest_${id}`);
    expect(attributes).toEqual([`Path=/api/v1/share/${token}`, "HttpOnly", "SameSite=Lax", `Max-Age=${WEEK_SECONDS}`]);
    // 32 random bytes, and nothing readable about the guest.
    expect(Buffer.from(value!, "base64url")).toHaveLength(32);
    expect(entered.body).not.toContain(value!);

    const [session, ...others] = await sessionsOf(id);
    expect(others).toEqual([]);
    expect(session).toMatchObject({
      workspaceId: "a",
      tokenHash: sha256(value!),
      verifiedAt: null,
      otpHash: null,
      otpExpiresAt: null,
      otpAttempts: 0,
      otpSends: 0,
      revokedAt: null,
    });
    expect(session!.expiresAt.getTime() - session!.createdAt.getTime()).toBe(WEEK_SECONDS * 1000);
    expect(session!.expiresAt.getTime()).toBeGreaterThanOrEqual(before + WEEK_SECONDS * 1000);
  });

  it("is Secure in production", () => {
    const input = { shareLinkId: "l", shareToken: "t", token: "v" };
    expect(guestCookie({ ...input, secure: true })).toMatch(/; Secure$/);
    expect(guestCookie({ ...input, secure: false })).not.toContain("Secure");
  });

  it("ignores a validly signed codec_guest_review cookie", async () => {
    const { id, token } = await makeLink();
    const entered = await new Browser().enter(token, { name: "Sam", email: "sam@client.test" });
    expect(entered.statusCode).toBe(200);
    const [session] = await sessionsOf(id);
    const secret = process.env.BETTER_AUTH_SECRET ?? "dev-guest-cookie-secret-change-me";
    const payload = Buffer.from(
      JSON.stringify({
        shareLinkId: id,
        guestId: session!.guestIdentityId,
        name: "Sam",
        email: "sam@client.test",
        exp: Date.now() + 60_000,
      }),
    ).toString("base64url");
    const signature = createHmac("sha256", secret).update(payload).digest("base64url");

    const browser = new Browser();
    browser.keep(`codec_guest_review=${encodeURIComponent(`${payload}.${signature}`)}; Path=/`);
    expect((await browser.view(token)).json()).toMatchObject({ guest: null, requiresGuestEntry: true });
    expect((await browser.comment(token)).statusCode).toBe(401);
  });

  it.each([
    ["revoked", { revokedAt: new Date() }],
    ["expired", { createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) }],
  ])("refuses a %s session", async (_state, set) => {
    const { id, token } = await makeLink();
    const browser = new Browser();
    await browser.enter(token, { name: "Sam", email: "sam@client.test" });
    expect((await browser.view(token)).json()).toMatchObject({ guest: { name: "Sam" } });

    await handle.db.update(guestSessions).set(set).where(eq(guestSessions.shareLinkId, id));
    expect((await browser.view(token)).json()).toMatchObject({ guest: null, requiresGuestEntry: true });
    const refused = await browser.comment(token);
    expect([refused.statusCode, refused.json().code]).toEqual([401, "GUEST_SESSION_REQUIRED"]);
  });

  it("does not accept one link's session under another link's cookie name", async () => {
    const [one, two] = [await makeLink(), await makeLink()];
    const entered = await new Browser().enter(one.token, { name: "Sam", email: "sam@client.test" });
    const value = String(entered.headers["set-cookie"]).split(";")[0]!.split("=")[1]!;
    const browser = new Browser();
    browser.keep(`cs_guest_${two.id}=${value}; Path=/`);
    expect((await browser.view(two.token)).json()).toMatchObject({ guest: null });
    expect((await browser.comment(two.token)).statusCode).toBe(401);
  });

  it("does not tell someone who types a known address the name behind it", async () => {
    const { token } = await makeLink();
    await new Browser().enter(token, { name: "Samantha Private", email: "sam@client.test" });

    const stranger = new Browser();
    const entered = await stranger.enter(token, { name: "Stranger", email: "sam@client.test" });
    expect(entered.json()).toEqual({ authenticated: true, guest: { name: "Stranger", email: "sam@client.test" } });
    const view = await stranger.view(token);
    expect(view.json()).toMatchObject({ guest: { name: "Stranger", email: "sam@client.test" } });
    expect(view.body).not.toContain("Samantha Private");
  });
});

describe("share link passcodes", () => {
  const guest = { name: "Sam", email: "sam@client.test" };
  /** As stored before B6a: SHA-256 salted with the link id. */
  async function legacyLink(passcode: string) {
    const link = await makeLink();
    await handle.db
      .update(shareLinks)
      .set({ passcodeHash: sha256(`${link.id}:${passcode}`), passcodeAlgo: "sha256" })
      .where(eq(shareLinks.id, link.id));
    return link;
  }

  it("stores a new passcode as argon2id with the OWASP minimum, and none as null", async () => {
    const body = { scope: "video", assetId: "asset-a", mode: "review" };
    const locked = await asOwnerA("POST", "/share-links", { ...body, passcode: "4321" });
    expect(locked.statusCode, locked.body).toBe(201);
    expect(locked.body).not.toContain("argon2");
    const { shareLink, token } = locked.json() as { shareLink: { id: string }; token: string };
    const row = await linkRow(shareLink.id);
    expect(row.passcodeAlgo).toBe("argon2id");
    expect(row.passcodeHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);

    const browser = new Browser();
    expect((await browser.view(token)).json()).toMatchObject({ requiresPasscode: true, versions: [] });
    for (const passcode of [undefined, "", "1234", row.passcodeHash!.slice(0, 64)]) {
      const refused = await browser.enter(token, { ...guest, passcode });
      expect([refused.statusCode, refused.json().code]).toEqual([403, "INVALID_PASSCODE"]);
    }
    expect(await sessionsOf(shareLink.id)).toEqual([]);
    expect((await browser.enter(token, { ...guest, passcode: "4321" })).statusCode).toBe(200);
    expect((await browser.view(token)).json()).toMatchObject({ requiresPasscode: false, guest });
    // An argon2id hash is left alone.
    expect((await linkRow(shareLink.id)).passcodeHash).toBe(row.passcodeHash);

    const open = await asOwnerA("POST", "/share-links", body);
    expect(await linkRow(open.json().shareLink.id)).toMatchObject({ passcodeHash: null, passcodeAlgo: null });
  });

  it("rehashes an old SHA-256 passcode on the next right entry, not on a wrong one", async () => {
    const { id, token } = await legacyLink("4321");
    const old = await linkRow(id);

    const wrong = await new Browser().enter(token, { ...guest, passcode: "9999" });
    expect([wrong.statusCode, wrong.json().code]).toEqual([403, "INVALID_PASSCODE"]);
    expect(await linkRow(id)).toEqual(old);

    expect((await new Browser().enter(token, { ...guest, passcode: "4321" })).statusCode).toBe(200);
    const rehashed = await linkRow(id);
    expect(rehashed.passcodeAlgo).toBe("argon2id");
    expect(rehashed.passcodeHash).toMatch(/^\$argon2id\$/);
    // Not a state change: nobody's open edit of the link goes stale.
    expect(rehashed.rowVersion).toBe(old.rowVersion);

    expect((await new Browser().enter(token, { ...guest, passcode: "4321" })).statusCode).toBe(200);
    expect((await new Browser().enter(token, { ...guest, passcode: "9999" })).statusCode).toBe(403);
  });

  it.each([
    ["a@client.test", "b@client.test"],
    ["b@client.test", "a@client.test"],
  ])("lets two first entries at once both in, and keeps the hash of the one that commits first (%s, then %s)", async (first, second) => {
    const { id, token } = await legacyLink("4321");
    const old = await linkRow(id);
    const enter = (email: string) => () => new Browser().enter(token, { name: "Sam", email, passcode: "4321" });

    // Both have checked the old hash and carry their own new one when they reach the lock.
    const both = await inOrder({ table: "share_links", id }, enter(first), enter(second));
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);

    // `xmin` is the transaction that wrote a row, so it names the entry whose hash the link kept.
    const { rows } = await handle.pool.query<{ email: string; wrote_hash: boolean }>(
      `SELECT g.email, s.xmin = l.xmin AS wrote_hash
         FROM guest_sessions s
         JOIN guest_identities g ON g.id = s.guest_identity_id
         JOIN share_links l ON l.id = s.share_link_id
        WHERE l.id = $1`,
      [id],
    );
    expect(Object.fromEntries(rows.map((row) => [row.email, row.wrote_hash]))).toEqual({ [first]: true, [second]: false });

    const kept = await linkRow(id);
    expect([kept.passcodeAlgo, kept.rowVersion]).toEqual(["argon2id", old.rowVersion]);
    expect((await new Browser().enter(token, { ...guest, passcode: "4321" })).statusCode).toBe(200);
    expect((await new Browser().enter(token, { ...guest, passcode: "9999" })).statusCode).toBe(403);
  });

  it("checks a hash only with the algorithm the row names", async () => {
    // The right passcode for the old scheme, on a row that says argon2id.
    const mislabelled = await legacyLink("4321");
    await handle.db.update(shareLinks).set({ passcodeAlgo: "argon2id" }).where(eq(shareLinks.id, mislabelled.id));
    const refused = await new Browser().enter(mislabelled.token, { ...guest, passcode: "4321" });
    expect([refused.statusCode, refused.json().code]).toEqual([403, "INVALID_PASSCODE"]);
    expect(await sessionsOf(mislabelled.id)).toEqual([]);
  });
});
