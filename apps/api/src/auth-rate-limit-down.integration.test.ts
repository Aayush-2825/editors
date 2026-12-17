/**
 * A9 review K: when the limiter cannot count (Redis stopped or failing), every
 * auth endpoint fails closed with 503 AUTH_TEMPORARILY_UNAVAILABLE. The limit
 * is never skipped, and the request never reaches Better Auth.
 */
import { createRedisClient } from "@repo/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, mailbox, startHarnessWith, stopHarness } from "../test/fixtures.js";

// Nothing listens on port 1: the client keeps reconnecting, and with the
// production options (no per-request retry limit) its commands wait in the
// offline queue, as they would while Redis is down.
const stopped = createRedisClient("redis://127.0.0.1:1");
stopped.on("error", () => undefined);

const ORIGIN = { origin: "http://localhost:3000" };

beforeAll(async () => {
  await startHarnessWith(undefined, undefined, stopped, { authRateLimit: true });
});
afterAll(async () => {
  await stopHarness();
  stopped.disconnect();
});

const expectUnavailable = (response: { statusCode: number; json: () => unknown; headers: Record<string, unknown> }) => {
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    code: "AUTH_TEMPORARILY_UNAVAILABLE",
    message: "Sign-in is briefly unavailable. Try again in a minute.",
  });
  expect(response.headers["retry-after"]).toBe("30");
};

describe("Redis down", () => {
  it.each([
    ["magic link", "POST", "/api/auth/sign-in/magic-link", { email: "maya@starship.test", callbackURL: "http://localhost:3000/" }],
    ["password sign-in", "POST", "/api/auth/sign-in/email", { email: "maya@starship.test", password: "whatever-password" }],
    ["sign-up", "POST", "/api/auth/sign-up/email", { name: "New", email: "new@nobody.test", password: "a-long-password-123" }],
    ["session", "GET", "/api/auth/get-session", undefined],
  ] as const)("%s: 503, and the library never runs", async (_label, method, url, payload) => {
    const before = mailbox.sent.length;
    const started = Date.now();
    const response = await app.inject({ method, url, headers: ORIGIN, ...(payload ? { payload } : {}) });
    expectUnavailable(response);
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(mailbox.sent.length).toBe(before);
    // It answers promptly rather than waiting for Redis to come back.
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
