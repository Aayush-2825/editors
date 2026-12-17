/**
 * Rate limits for every flow that sends mail or checks a secret (A9).
 *
 * Better Auth's own limiter is off: this one covers every `/api/auth/*` path,
 * counts per email as well as per IP, and answers one 429 shape. It runs before
 * the sign-up invitation gate and before Better Auth, and counts a request
 * whether or not the email has an account, so the limit itself reveals nothing.
 *
 * Buckets:
 * - per IP and flow (table below), plus a 100/min backstop over all auth paths;
 * - `send`: every flow that sends mail, 5 per 15 min per email;
 * - `verify`: every flow that checks an email-keyed secret, 10 per 15 min per
 *   email and IP, with a 30 per hour per-email ceiling across IPs.
 *
 * Counters are fixed windows in Redis (memory without Redis). Emails are hashed
 * so raw addresses never sit in Redis. If Redis fails the request goes through
 * (as the global limiter does, `skipOnError`): an outage must not lock
 * everyone out of signing in.
 */
import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import { ApiHttpError } from "../lib/errors.js";
import { canonicalPathname } from "./better-auth.js";

const MINUTE = 60_000;

interface Limit {
  readonly max: number;
  readonly windowMs: number;
}

type EmailBucket = "send" | "verify";

interface FlowRule {
  readonly ip: Limit;
  readonly email?: EmailBucket;
}

/** Per-IP limits by Better Auth path (relative to `/api/auth`). */
export const AUTH_FLOW_RULES: Readonly<Record<string, FlowRule>> = {
  "/sign-in/email": { ip: { max: 10, windowMs: MINUTE }, email: "verify" },
  "/sign-up/email": { ip: { max: 5, windowMs: 10 * MINUTE }, email: "send" },
  "/sign-in/magic-link": { ip: { max: 5, windowMs: MINUTE }, email: "send" },
  "/email-otp/send-verification-otp": { ip: { max: 5, windowMs: MINUTE }, email: "send" },
  "/sign-in/email-otp": { ip: { max: 10, windowMs: MINUTE }, email: "verify" },
  "/email-otp/verify-email": { ip: { max: 10, windowMs: MINUTE }, email: "verify" },
  "/email-otp/check-verification-otp": { ip: { max: 10, windowMs: MINUTE }, email: "verify" },
  "/request-password-reset": { ip: { max: 5, windowMs: MINUTE }, email: "send" },
  "/email-otp/request-password-reset": { ip: { max: 5, windowMs: MINUTE }, email: "send" },
  "/forget-password/email-otp": { ip: { max: 5, windowMs: MINUTE }, email: "send" },
  "/reset-password": { ip: { max: 10, windowMs: MINUTE } },
  "/email-otp/reset-password": { ip: { max: 10, windowMs: MINUTE }, email: "verify" },
  "/send-verification-email": { ip: { max: 5, windowMs: MINUTE }, email: "send" },
  "/two-factor/send-otp": { ip: { max: 5, windowMs: MINUTE } },
  "/two-factor/verify-otp": { ip: { max: 5, windowMs: MINUTE } },
  "/two-factor/verify-totp": { ip: { max: 5, windowMs: MINUTE } },
  "/two-factor/verify-backup-code": { ip: { max: 5, windowMs: MINUTE } },
  "/magic-link/verify": { ip: { max: 20, windowMs: MINUTE } },
  "/verify-email": { ip: { max: 20, windowMs: MINUTE } },
  "/change-password": { ip: { max: 5, windowMs: MINUTE } },
  "/verify-password": { ip: { max: 5, windowMs: MINUTE } },
  "/two-factor/enable": { ip: { max: 5, windowMs: MINUTE } },
  "/two-factor/disable": { ip: { max: 5, windowMs: MINUTE } },
};

export const AUTH_BACKSTOP: Limit = { max: 100, windowMs: MINUTE };
export const SEND_PER_EMAIL: Limit = { max: 5, windowMs: 15 * MINUTE };
export const VERIFY_PER_EMAIL_AND_IP: Limit = { max: 10, windowMs: 15 * MINUTE };
export const VERIFY_PER_EMAIL: Limit = { max: 30, windowMs: 60 * MINUTE };

export const RATE_LIMITED_MESSAGE = "Too many attempts. Try again in a few minutes.";

/** The one 429 every limiter answers; it never says which bucket tripped. */
export function rateLimited(retryAfterSeconds: number): ApiHttpError {
  return new ApiHttpError(429, "RATE_LIMITED", RATE_LIMITED_MESSAGE, {
    "Retry-After": String(Math.max(1, Math.ceil(retryAfterSeconds))),
  });
}

export interface Counter {
  /** Adds one hit; returns the count in the current window and ms until it resets. */
  hit(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }>;
}

export function createRedisCounter(redis: Redis): Counter {
  return {
    async hit(key, windowMs) {
      const results = await redis.multi().incr(key).pttl(key).exec();
      const count = Number(results?.[0]?.[1] ?? 0);
      let ttlMs = Number(results?.[1]?.[1] ?? -1);
      if (ttlMs < 0) {
        await redis.pexpire(key, windowMs);
        ttlMs = windowMs;
      }
      return { count, ttlMs };
    },
  };
}

export function createMemoryCounter(now: () => number = Date.now): Counter {
  const windows = new Map<string, { count: number; resetAt: number }>();
  return {
    async hit(key, windowMs) {
      const t = now();
      if (windows.size > 10_000) {
        for (const [k, w] of windows) if (w.resetAt <= t) windows.delete(k);
      }
      const current = windows.get(key);
      const entry = current && current.resetAt > t ? current : { count: 0, resetAt: t + windowMs };
      entry.count += 1;
      windows.set(key, entry);
      return { count: entry.count, ttlMs: entry.resetAt - t };
    },
  };
}

/** Lower-cased and trimmed, then hashed: the key never holds the address. */
export function emailKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32);
}

export function readBodyEmail(request: FastifyRequest): string | null {
  const body = request.body;
  if (!body || typeof body !== "object") return null;
  const email = (body as Record<string, unknown>).email;
  if (typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  return normalized.length > 0 && normalized.length <= 320 ? normalized : null;
}

/**
 * The Better Auth path of an `/api/auth/*` request, as the library routes it:
 * query string dropped, repeated and trailing slashes collapsed, lower-cased
 * (the library's router is case-sensitive, so this only widens the match).
 */
/**
 * The Better Auth endpoint a URL names, as the library resolves it
 * (`canonicalPathname`). Non-canonical spellings never get this far: the auth
 * routes answer them 404 before any check runs.
 */
export function authPathOf(url: string, basePath = "/api/auth"): string | null {
  const pathname = canonicalPathname(url);
  if (pathname !== basePath && !pathname.startsWith(`${basePath}/`)) return null;
  return pathname.slice(basePath.length) || "/";
}

/** The flow a path belongs to; its name keys the bucket, so path parameters cannot split it. */
function flowOf(authPath: string): string | undefined {
  if (AUTH_FLOW_RULES[authPath]) return authPath;
  // `/reset-password/:token` is the link form of `/reset-password`.
  if (authPath.startsWith("/reset-password/")) return "/reset-password";
  return undefined;
}

export interface RateLimiter {
  /** Counts the hit; throws `429 RATE_LIMITED` once over the limit. */
  consume(key: string, limit: Limit): Promise<void>;
  /** The per-IP, backstop and per-email limits of one `/api/auth/*` request. */
  checkAuthRequest(request: FastifyRequest): Promise<void>;
  /** A per-email limit for a public route that sends mail (`send` bucket keys stay separate). */
  checkEmail(scope: string, email: string, limit: Limit): Promise<void>;
}

export interface RateLimiterOptions {
  readonly redis?: Redis;
  readonly counter?: Counter;
  readonly enabled: boolean;
  readonly log?: (message: string) => void;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const counter = options.counter ?? (options.redis ? createRedisCounter(options.redis) : createMemoryCounter());
  const log = options.log ?? ((message: string) => console.warn(message));

  const consume = async (key: string, limit: Limit) => {
    if (!options.enabled) return;
    let result: { count: number; ttlMs: number };
    try {
      result = await counter.hit(`rl:${key}`, limit.windowMs);
    } catch (err) {
      log(`[rate-limit] counter unavailable, request allowed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (result.count > limit.max) throw rateLimited(result.ttlMs / 1000);
  };

  return {
    consume,
    async checkAuthRequest(request) {
      if (!options.enabled || request.method === "OPTIONS") return;
      const authPath = authPathOf(request.url);
      if (!authPath) return;
      const ip = request.ip;
      await consume(`auth:ip:all:${ip}`, AUTH_BACKSTOP);

      const flow = flowOf(authPath);
      const rule = flow ? AUTH_FLOW_RULES[flow] : undefined;
      if (!flow || !rule) return;
      await consume(`auth:ip:${flow}:${ip}`, rule.ip);

      if (!rule.email || request.method !== "POST") return;
      const email = readBodyEmail(request);
      if (!email) return;
      const hashed = emailKey(email);
      if (rule.email === "send") {
        await consume(`auth:email:send:${hashed}`, SEND_PER_EMAIL);
      } else {
        await consume(`auth:email:verify:${hashed}:${ip}`, VERIFY_PER_EMAIL_AND_IP);
        await consume(`auth:email:verify:${hashed}`, VERIFY_PER_EMAIL);
      }
    },
    async checkEmail(scope, email, limit) {
      await consume(`${scope}:email:${emailKey(email)}`, limit);
    },
  };
}
