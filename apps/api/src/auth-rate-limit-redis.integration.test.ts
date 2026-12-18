/**
 * A9 review B: the Redis counter sets a key's expiry in the same atomic step
 * that creates it, so no key can ever be left without a TTL (a key with no
 * TTL would lock its client or address out for good).
 */
import { createRedisClient } from "@repo/auth";
import { generateId } from "@repo/db/testing";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createRedisCounter } from "./plugins/auth-rate-limit.js";

const redis = createRedisClient(process.env.REDIS_URL ?? "redis://localhost:6379");
const prefix = `rl-test:${generateId()}`;
afterAll(async () => {
  const keys = await redis.keys(`${prefix}:*`);
  if (keys.length > 0) await redis.del(...keys);
  await redis.quit();
});

describe("createRedisCounter", () => {
  it("counts and sets the expiry in one transaction, never with a separate call", async () => {
    const counter = createRedisCounter(redis);
    const pexpire = vi.spyOn(redis, "pexpire");
    const multi = vi.spyOn(redis, "multi");
    const key = `${prefix}:single`;
    const first = await counter.hit(key, 60_000);
    const second = await counter.hit(key, 60_000);
    expect([first.count, second.count]).toEqual([1, 2]);
    expect(first.ttlMs).toBeGreaterThan(0);
    expect(first.ttlMs).toBeLessThanOrEqual(60_000);
    expect(pexpire).not.toHaveBeenCalled();
    expect(multi).toHaveBeenCalledTimes(2);
    pexpire.mockRestore();
    multi.mockRestore();
  });

  it("every key has a TTL after many parallel hits, and counts are exact", async () => {
    const counter = createRedisCounter(redis);
    const keys = Array.from({ length: 10 }, (_, i) => `${prefix}:parallel:${i}`);
    const results = await Promise.all(
      Array.from({ length: 200 }, (_, i) => counter.hit(keys[i % keys.length]!, 30_000)),
    );
    for (const key of keys) {
      expect(await redis.pttl(key)).toBeGreaterThan(0);
      expect(Number(await redis.get(key))).toBe(20);
    }
    const perKey = new Map<string, number[]>();
    results.forEach((r, i) => perKey.set(keys[i % keys.length]!, [...(perKey.get(keys[i % keys.length]!) ?? []), r.count]));
    for (const counts of perKey.values()) expect([...counts].sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("a key left without a TTL gets one on its next hit; a running window is not extended", async () => {
    const counter = createRedisCounter(redis);
    const stuck = `${prefix}:stuck`;
    await redis.set(stuck, "7");
    expect(await redis.pttl(stuck)).toBe(-1);
    expect((await counter.hit(stuck, 60_000)).count).toBe(8);
    expect(await redis.pttl(stuck)).toBeGreaterThan(0);

    const running = `${prefix}:running`;
    await counter.hit(running, 60_000);
    await redis.pexpire(running, 5_000);
    await counter.hit(running, 60_000);
    expect(await redis.pttl(running)).toBeLessThanOrEqual(5_000);
  });
});
