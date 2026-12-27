/**
 * The playlist cache as the API is really put together: `buildApiServer` hands its Redis to the video
 * routes. What the cache itself does is in `media-derived-keys` and `services/hls-rewriter`.
 */
import { randomUUID } from "node:crypto";
import { eq, shareLinks, versions } from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import { createFakeStorage } from "@repo/storage/testing";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { app, cookie, handle, startHarnessWith, stopHarness } from "../test/fixtures.js";

const fake = createFakeStorage();
// A folder of this run: the Redis is shared with the other test files.
const FOLDER = `workspaces/a/derived/version-a/${randomUUID()}`;
const FILES = {
  "master.m3u8": "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2950000\n720p.m3u8\n",
  "720p.m3u8": "#EXTM3U\n#EXTINF:2.0,\n720p_0000.ts\n#EXT-X-ENDLIST\n",
};
const keptAs = (name: string) => `hls:manifest:${FOLDER}/${name}`;
let redis: Redis;

const playlist = (name: string, as = cookie) =>
  app.inject({
    method: "GET",
    url: `/api/v1/workspace/videos/versions/version-a/hls/${name}`,
    headers: { origin: "http://localhost:3000", "x-workspace-slug": "studio-a", cookie: as },
  });

beforeAll(async () => {
  redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379");
  await startHarnessWith(undefined, fake as StorageClient, redis);
  for (const [name, body] of Object.entries(FILES)) {
    fake.objects.set(`${FOLDER}/${name}`, { contentLength: body.length, contentType: "x", eTag: null, body });
  }
  await handle.db.update(versions).set({ hlsMasterKey: `${FOLDER}/master.m3u8` }).where(eq(versions.id, "version-a"));
}, 60_000);

afterAll(async () => {
  await redis?.del(...Object.keys(FILES).map(keptAs)).catch(() => undefined);
  await stopHarness();
  await redis?.quit().catch(() => undefined);
});

it("the served playlist routes read storage once and then Redis, and no browser keeps the answer", async () => {
  const read = vi.spyOn(fake, "getObjectText");
  for (const [name, stored] of Object.entries(FILES)) {
    read.mockClear();
    const answers = [await playlist(name), await playlist(name)];
    for (const answer of answers) {
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.headers["cache-control"]).toBe("private, no-store");
    }
    expect(read.mock.calls, name).toEqual([[`${FOLDER}/${name}`]]);
    // The file as it is stored, without a signed address, and not for ever.
    expect(await redis.get(keptAs(name))).toBe(stored);
    const seconds = await redis.ttl(keptAs(name));
    expect(seconds > 0 && seconds <= 3600, `${seconds} s`).toBe(true);
    // Kept is not open: who asks is checked before the cache is.
    expect((await playlist(name, "")).statusCode).toBe(401);
  }
});

it("the guest's playlist routes keep it too, and still ask who is asking first", async () => {
  await handle.db.update(versions).set({ isClientVisible: true }).where(eq(versions.id, "version-a"));
  await redis.del(...Object.keys(FILES).map(keptAs));
  const read = vi.spyOn(fake, "getObjectText");
  const guest = (name: string) => app.inject({ method: "GET", url: `/api/v1/share/token-a/hls/version-a/${name}`, headers: { origin: "http://localhost:3000" } });
  for (const [name, stored] of Object.entries(FILES)) {
    read.mockClear();
    for (const answer of [await guest(name), await guest(name)]) {
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.headers["cache-control"]).toBe("private, no-store");
    }
    expect(read.mock.calls, name).toEqual([[`${FOLDER}/${name}`]]);
    expect(await redis.get(keptAs(name))).toBe(stored);
  }
  // A link that is closed, or a version no longer shown, gets nothing out of the cache.
  await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, "version-a"));
  for (const name of Object.keys(FILES)) expect((await guest(name)).statusCode).toBe(404);
  await handle.db.update(versions).set({ isClientVisible: true }).where(eq(versions.id, "version-a"));
  await handle.db.update(shareLinks).set({ revokedAt: new Date(), status: "revoked" });
  for (const name of Object.keys(FILES)) expect([404, 410]).toContain((await guest(name)).statusCode);
});
