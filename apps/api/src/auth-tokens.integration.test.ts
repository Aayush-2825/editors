/**
 * A9 review H: sign-in links and codes live as long as ARCHITECTURE and the UI
 * say (magic link 15 minutes, single use; email code 10 minutes, 5 attempts),
 * and the database never holds them in a form that can be used or reversed.
 */
import { desc, gt, verifications } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, mailbox, startHarness, stopHarness } from "../test/fixtures.js";

const ORIGIN = { origin: "http://localhost:3000" };
const OWNER = "maya@starship.test";
const MINUTE = 60_000;

beforeAll(startHarness);
afterAll(stopHarness);

const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers: ORIGIN, payload });
const lastMail = (type: string) => [...mailbox.sent].reverse().find((m) => m.type === type && m.to === OWNER) as
  | { url?: string; token?: string; otp?: string }
  | undefined;
const newRows = (since: Date) =>
  handle.db.select().from(verifications).where(gt(verifications.createdAt, since)).orderBy(desc(verifications.createdAt));
const lifetime = (row: { createdAt: Date; expiresAt: Date }) => row.expiresAt.getTime() - row.createdAt.getTime();

describe("magic link", () => {
  it("lasts 15 minutes, works once, and only its hash is stored", async () => {
    const since = new Date(Date.now() - 1_000);
    expect((await post("/api/auth/sign-in/magic-link", { email: OWNER, callbackURL: "http://localhost:3000/" })).statusCode).toBe(200);
    const token = lastMail("magic_link")?.token;
    expect(token).toMatch(/^[A-Za-z0-9_-]{16,}$/);

    const rows = await newRows(since);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain(token!);
    expect(Math.abs(lifetime(rows[0]!) - 15 * MINUTE)).toBeLessThan(5_000);

    const url = new URL(lastMail("magic_link")!.url!);
    const first = await app.inject({ method: "GET", url: `${url.pathname}${url.search}` });
    expect(first.statusCode).toBe(302);
    expect(String(first.headers.location)).not.toContain("error");
    const again = await app.inject({ method: "GET", url: `${url.pathname}${url.search}` });
    expect(again.statusCode).toBe(302);
    expect(String(again.headers.location)).toContain("error=");
  });
});

describe("email code", () => {
  it("lasts 10 minutes, allows 5 attempts, and only its hash is stored", async () => {
    const since = new Date(Date.now() - 1_000);
    expect((await post("/api/auth/email-otp/send-verification-otp", { email: OWNER, type: "sign-in" })).statusCode).toBe(200);
    const otp = lastMail("email_otp")?.otp;
    expect(otp).toMatch(/^\d{6}$/);

    const [row] = await newRows(since);
    expect(row).toBeDefined();
    expect(row!.value).not.toContain(otp!);
    // Hashed, not encrypted: a SHA-256 digest, base64url, then the attempt count.
    expect(row!.value).toMatch(/^[A-Za-z0-9_-]{43}:0$/);
    expect(Math.abs(lifetime(row!) - 10 * MINUTE)).toBeLessThan(5_000);

    const wrong = otp === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) {
      expect((await post("/api/auth/sign-in/email-otp", { email: OWNER, otp: wrong })).statusCode).toBe(400);
    }
    const signedIn = await post("/api/auth/sign-in/email-otp", { email: OWNER, otp });
    expect(signedIn.statusCode).toBe(200);
  });
});
