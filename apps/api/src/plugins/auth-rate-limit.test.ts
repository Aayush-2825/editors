import { describe, expect, it } from "vitest";
import { validateApiEnv } from "../env.js";
import {
  AUTH_FLOW_RULES,
  authPathOf,
  createMemoryCounter,
  emailKey,
} from "./auth-rate-limit.js";

describe("authPathOf", () => {
  it("resolves the path as a URL parser does (the path Better Auth routes on)", () => {
    expect(authPathOf("/api/auth/sign-up/email")).toBe("/sign-up/email");
    expect(authPathOf("/api/auth/sign-up/email?x=1")).toBe("/sign-up/email");
    expect(authPathOf("/api/auth/./sign-up/email")).toBe("/sign-up/email");
    expect(authPathOf("/api/auth/x/../sign-up/email")).toBe("/sign-up/email");
    expect(authPathOf("/api/auth/%2e/sign-up/email")).toBe("/sign-up/email");
    expect(authPathOf("/api/auth\\sign-up\\email")).toBe("/sign-up/email");
    // Case and empty segments are kept: the library treats them as other paths,
    // and the auth routes answer them 404 (default deny).
    expect(authPathOf("/api/auth/Sign-Up/Email")).toBe("/Sign-Up/Email");
    expect(authPathOf("/api/v1/me")).toBeNull();
    expect(authPathOf("/api/authx/sign-in/email")).toBeNull();
  });
});

describe("rules", () => {
  it("every flow that sends mail or checks an email-keyed secret has an email bucket", () => {
    const send = Object.entries(AUTH_FLOW_RULES).filter(([, r]) => r.email === "send").map(([p]) => p);
    const verify = Object.entries(AUTH_FLOW_RULES).filter(([, r]) => r.email === "verify").map(([p]) => p);
    expect(send.sort()).toEqual(
      [
        "/sign-up/email",
        "/sign-in/magic-link",
        "/email-otp/send-verification-otp",
        "/request-password-reset",
        "/email-otp/request-password-reset",
        "/forget-password/email-otp",
        "/send-verification-email",
      ].sort(),
    );
    expect(verify.sort()).toEqual(
      [
        "/sign-in/email",
        "/sign-in/email-otp",
        "/email-otp/verify-email",
        "/email-otp/check-verification-otp",
        "/email-otp/reset-password",
      ].sort(),
    );
  });

  it("hashes emails, normalised, so keys never hold the address", () => {
    expect(emailKey(" Maya@Starship.TEST ")).toBe(emailKey("maya@starship.test"));
    expect(emailKey("maya@starship.test")).not.toContain("maya");
  });
});

describe("memory counter", () => {
  it("counts in a fixed window and resets after it", async () => {
    let now = 1_000;
    const counter = createMemoryCounter(() => now);
    expect((await counter.hit("k", 60_000)).count).toBe(1);
    expect(await counter.hit("k", 60_000)).toEqual({ count: 2, ttlMs: 60_000 });
    now += 60_000;
    expect((await counter.hit("k", 60_000)).count).toBe(1);
  });
});

describe("production configuration of the limiter", () => {
  const env = {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://app_runtime@localhost:5432/codec",
    REDIS_URL: "redis://localhost:6379",
    ROOT_DOMAIN: "starship.test",
    APP_URL: "https://app.starship.test",
    API_URL: "https://api.starship.test",
    BETTER_AUTH_SECRET: "a-secret-that-is-at-least-32-characters",
    EMAIL_FROM: "noreply@starship.test",
    S3_ENDPOINT: "https://files.starship.test",
    S3_REGION: "auto",
    S3_BUCKET: "media",
    S3_ACCESS_KEY_ID: "key",
    S3_SECRET_ACCESS_KEY: "secret",
    BILLING_WEBHOOK_SECRET: "whsec",
    TRUST_PROXY: "172.30.0.10,172.30.0.11",
    SHARE_LINK_TOKEN_KEYS: `k1:${Buffer.alloc(32, 1).toString("base64")}`,
  };

  it("starts with the proxy hops named", () => {
    expect(() => validateApiEnv(env)).not.toThrow();
  });

  it("needs TRUST_PROXY in production and never trusts every address", () => {
    expect(() => validateApiEnv({ ...env, TRUST_PROXY: "" })).toThrow(/TRUST_PROXY is required/);
    for (const all of ["true", "*", "0.0.0.0/0", "::/0"]) {
      expect(() => validateApiEnv({ ...env, TRUST_PROXY: all })).toThrow(/must name the proxy hops/);
    }
  });

  it("refuses AUTH_RATE_LIMIT=off in production", () => {
    expect(() => validateApiEnv({ ...env, AUTH_RATE_LIMIT: "off" })).toThrow(/cannot be off in production/);
    expect(() => validateApiEnv({ ...env, AUTH_RATE_LIMIT: "maybe" })).toThrow(/on or off/);
    expect(() => validateApiEnv({ ...env, AUTH_RATE_LIMIT: "on" })).not.toThrow();
    expect(() => validateApiEnv({ ...env, NODE_ENV: "development", AUTH_RATE_LIMIT: "off" })).not.toThrow();
  });
});
