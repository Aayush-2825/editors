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
 * - `get-session` with a session cookie: 100/min for that session and 1,000/min per
 *   IP, and not in the backstop, which people at one address share with sign-in;
 * - `send`: every flow that sends mail, 5 per 15 min per email;
 * - `verify`: every flow that checks an email-keyed secret, 10 per 15 min per
 *   email and IP, with a 30 per hour per-email ceiling across IPs.
 *
 * Counters are fixed windows in Redis (memory without Redis). Emails are hashed
 * so raw addresses never sit in Redis. If a count fails or takes longer than
 * `COUNTER_TIMEOUT_MS`, the request is refused with 503
 * AUTH_TEMPORARILY_UNAVAILABLE (fail closed, A9 review K): the limit is never
 * skipped.
 */
import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import { ENABLED_AUTH_PATHS } from "@repo/auth";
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
  "/two-factor/get-totp-uri": { ip: { max: 5, windowMs: MINUTE } },
  "/two-factor/generate-backup-codes": { ip: { max: 5, windowMs: MINUTE } },
  // Social sign-in: the start, the provider's callback and account linking.
  "/sign-in/social": { ip: { max: 10, windowMs: MINUTE } },
  "/callback/:id": { ip: { max: 20, windowMs: MINUTE } },
  "/link-social": { ip: { max: 5, windowMs: MINUTE } },
  "/unlink-account": { ip: { max: 5, windowMs: MINUTE } },
  "/get-access-token": { ip: { max: 10, windowMs: MINUTE } },
  "/refresh-token": { ip: { max: 10, windowMs: MINUTE } },
  // Session and account management by a signed-in user.
  "/get-session": { ip: { max: 100, windowMs: MINUTE } },
  "/list-sessions": { ip: { max: 30, windowMs: MINUTE } },
  "/list-accounts": { ip: { max: 30, windowMs: MINUTE } },
  "/account-info": { ip: { max: 30, windowMs: MINUTE } },
  "/update-session": { ip: { max: 10, windowMs: MINUTE } },
  "/update-user": { ip: { max: 10, windowMs: MINUTE } },
  "/revoke-session": { ip: { max: 10, windowMs: MINUTE } },
  "/revoke-sessions": { ip: { max: 10, windowMs: MINUTE } },
  "/revoke-other-sessions": { ip: { max: 10, windowMs: MINUTE } },
  "/sign-out": { ip: { max: 20, windowMs: MINUTE } },
  // Mounted but switched off in the library (they answer 400 or 404).
  "/change-email": { ip: { max: 5, windowMs: MINUTE } },
  "/email-otp/request-email-change": { ip: { max: 5, windowMs: MINUTE } },
  "/email-otp/change-email": { ip: { max: 5, windowMs: MINUTE } },
  "/delete-user": { ip: { max: 5, windowMs: MINUTE } },
};

/**
 * Any enabled path without a rule of its own (GET-only ones such as `/ok`,
 * `/error`, `/delete-user/callback`): strict, per IP and path. Every enabled
 * path that accepts anything but GET must have its own rule (tested).
 */
export const DEFAULT_AUTH_RULE: FlowRule = { ip: { max: 10, windowMs: MINUTE } };

export const AUTH_BACKSTOP: Limit = { max: 100, windowMs: MINUTE };
/**
 * Every page asks who is signed in, and so does every return to a tab. It checks no secret that
 * can be guessed. The limit per address is for made-up cookies, each of which is a new session here.
 */
export const SESSION_READS: Limit = { max: 100, windowMs: MINUTE };
export const SESSION_READS_PER_IP: Limit = { max: 1_000, windowMs: MINUTE };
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

export const AUTH_UNAVAILABLE_MESSAGE = "Sign-in is briefly unavailable. Try again in a minute.";

/**
 * The answer when the limiter cannot count (A9 review K): fail closed. An auth
 * request whose limit cannot be checked is refused, never let through.
 */
export function authUnavailable(): ApiHttpError {
  return new ApiHttpError(503, "AUTH_TEMPORARILY_UNAVAILABLE", AUTH_UNAVAILABLE_MESSAGE, { "Retry-After": "30" });
}

/**
 * How long a count may take. The production Redis client queues commands
 * while disconnected rather than failing them, so without this a Redis outage
 * would hang every auth request instead of refusing it.
 */
export const COUNTER_TIMEOUT_MS = 1_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`rate-limit counter timed out after ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export interface Counter {
  /** Adds one hit; returns the count in the current window and ms until it resets. */
  hit(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }>;
}

export function createRedisCounter(redis: Redis): Counter {
  return {
    async hit(key, windowMs) {
      // One MULTI: the expiry is set (only if the key has none, so a running
      // window is not extended) in the same transaction that counts, so no
      // key ever exists without a TTL.
      const results = await redis.multi().incr(key).pexpire(key, windowMs, "NX").pttl(key).exec();
      if (!results) throw new Error("rate-limit transaction aborted");
      for (const [error] of results) if (error) throw error;
      const count = Number(results[0]?.[1]);
      const ttlMs = Number(results[2]?.[1]);
      if (!Number.isFinite(count) || !(ttlMs > 0)) throw new Error("rate-limit counter returned no window");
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

/** The session a request says it is of, hashed: whether there is one is the library's to find out. */
function sessionKey(request: FastifyRequest): string | null {
  const token = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=([^;\s]+)/.exec(request.headers.cookie ?? "")?.[1];
  return token ? createHash("sha256").update(token).digest("hex").slice(0, 32) : null;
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
const ENABLED_PATTERNS = ENABLED_AUTH_PATHS.map((path) => ({
  path,
  pattern: new RegExp(`^${path.split("/").map((seg) => (seg.startsWith(":") ? "[^/]+" : seg)).join("/")}$`),
}));

/**
 * The flow a path belongs to: the enabled endpoint it matches (`/callback/:id`
 * for `/callback/google`). Its name keys the bucket, so path parameters cannot
 * split it. `/reset-password/:token` shares `/reset-password`'s bucket.
 */
export function flowOf(authPath: string): string | undefined {
  if (AUTH_FLOW_RULES[authPath]) return authPath;
  const matched = ENABLED_PATTERNS.find(({ pattern }) => pattern.test(authPath))?.path;
  if (matched === "/reset-password/:token") return "/reset-password";
  return matched;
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
      result = await withTimeout(counter.hit(`rl:${key}`, limit.windowMs), COUNTER_TIMEOUT_MS);
    } catch (err) {
      log(`[rate-limit] counter unavailable, request refused (503): ${err instanceof Error ? err.message : String(err)}`);
      throw authUnavailable();
    }
    if (result.count > limit.max) throw rateLimited(result.ttlMs / 1000);
  };

  return {
    consume,
    async checkAuthRequest(request) {
      if (!options.enabled) return;
      const authPath = authPathOf(request.url);
      if (!authPath) return;
      const ip = request.ip;
      const flow = flowOf(authPath);
      const session = flow === "/get-session" ? sessionKey(request) : null;
      if (session) {
        await consume(`auth:ip:session-reads:${ip}`, SESSION_READS_PER_IP);
        await consume(`auth:session-reads:${session}`, SESSION_READS);
        return;
      }
      await consume(`auth:ip:all:${ip}`, AUTH_BACKSTOP);

      if (!flow) return; // not an enabled endpoint: the auth routes answer 404
      const rule = AUTH_FLOW_RULES[flow] ?? DEFAULT_AUTH_RULE;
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
