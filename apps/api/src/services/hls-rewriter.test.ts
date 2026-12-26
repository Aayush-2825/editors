import type { Redis } from "ioredis";
import { describe, expect, it, vi } from "vitest";
import { readManifest, rewriteMasterPlaylist, rewriteVariantPlaylist, rewriteVttSprite } from "./hls-rewriter.js";

const sign = async (rel: string) => `signed:${rel}`;

describe("hls-rewriter relative paths", () => {
  it("signs plain segment, map and sprite names", async () => {
    expect(await rewriteVariantPlaylist("#EXTM3U\n#EXTINF:4,\n720p_0000.ts\n", sign)).toContain("signed:720p_0000.ts");
    expect(await rewriteVariantPlaylist('#EXT-X-MAP:URI="init.mp4"\n', sign)).toContain('URI="signed:init.mp4"');
    expect(await rewriteVttSprite("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nsprite.jpg#xywh=0,0,160,90\n", sign)).toContain(
      "signed:sprite.jpg#xywh=0,0,160,90",
    );
    expect(rewriteMasterPlaylist("#EXTM3U\n720p.m3u8\n", (p) => `/v/${p}`)).toContain("/v/720p.m3u8");
  });

  it.each([
    "../b/derived/x/seg.ts",
    "a/../../seg.ts",
    "a\\seg.ts",
    "a//seg.ts",
    "seg.ts?x=1",
    "%2e%2e/seg.ts",
    "%2E%2E%2Fseg.ts",
    "a%5Cseg.ts",
    "a%5cseg.ts",
    "/abs/seg.ts",
    "https://evil.test/seg.ts",
  ])("refuses to sign %s from a variant playlist", async (bad) => {
    await expect(rewriteVariantPlaylist(`#EXTM3U\n#EXTINF:4,\n${bad}\n`, sign)).rejects.toMatchObject({ statusCode: 404, code: "MEDIA_UNAVAILABLE" });
  });

  it("refuses a bad #EXT-X-MAP URI, a bad sprite name and a bad master entry", async () => {
    await expect(rewriteVariantPlaylist('#EXT-X-MAP:URI="../init.mp4"\n', sign)).rejects.toMatchObject({ code: "MEDIA_UNAVAILABLE" });
    await expect(rewriteVttSprite("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n../sprite.jpg#xywh=0,0,1,1\n", sign)).rejects.toMatchObject({
      code: "MEDIA_UNAVAILABLE",
    });
    expect(() => rewriteMasterPlaylist("#EXTM3U\n../720p.m3u8\n", (p) => p)).toThrowError(expect.objectContaining({ code: "MEDIA_UNAVAILABLE" }));
  });
});

describe("signing a long playlist", () => {
  const segments = Array.from({ length: 200 }, (_, n) => `480p_${String(n).padStart(4, "0")}.ts`);
  const playlist = ["#EXTM3U", '#EXT-X-MAP:URI="init.mp4"', ...segments.flatMap((name) => ["#EXTINF:2.000,", name]), "#EXT-X-ENDLIST", ""].join("\n");

  it("asks for every address at once, and keeps the lines in their order", async () => {
    let running = 0;
    let most = 0;
    const rewritten = await rewriteVariantPlaylist(playlist, async (rel) => {
      most = Math.max(most, ++running);
      // The first ones are the last to come back.
      await new Promise((resolve) => setTimeout(resolve, rel.endsWith("0.ts") ? 20 : 1));
      running--;
      return `signed:${rel}`;
    });
    expect(most).toBe(201);
    expect(rewritten).toBe(playlist.replace("init.mp4", "signed:init.mp4").replaceAll(/^480p_/gm, "signed:480p_"));
  });

  it("signs one sprite sheet once, however many pictures it holds", async () => {
    const cues = Array.from({ length: 5 }, (_, n) => `00:00:0${n}.000 --> 00:00:0${n + 1}.000\nsprite.jpg#xywh=${n},0,1,1`);
    const calls = vi.fn(sign);
    const rewritten = await rewriteVttSprite(["WEBVTT", ...cues, ""].join("\n\n"), calls);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(rewritten.match(/signed:sprite\.jpg#xywh=\d/g)).toHaveLength(5);
  });
});

describe("readManifest", () => {
  const KEY = "workspaces/a/derived/v/p2/480p.m3u8";
  function redisOf(over: { status?: string; fails?: boolean } = {}) {
    const kept = new Map<string, string>();
    const answer = async <T>(value: T) => {
      if (over.fails) throw new Error("down");
      return value;
    };
    const calls = {
      status: over.status ?? "ready",
      get: vi.fn((key: string) => answer(kept.get(key) ?? null)),
      set: vi.fn((...[key, value]: [key: string, value: string, unit: "EX", seconds: number]) => answer((kept.set(key, value), "OK"))),
    };
    return { redis: calls as unknown as Redis, calls, kept };
  }
  const storageOf = (text = "#EXTM3U\n480p_0000.ts\n") => ({ getObjectText: vi.fn(async (key: string) => `${text}# ${key}`) });

  it("reads storage once an hour for each object, by its full key", async () => {
    const { redis, calls } = redisOf();
    const storage = storageOf();
    const first = await readManifest(storage, KEY, redis);
    expect(await readManifest(storage, KEY, redis)).toBe(first);
    expect(storage.getObjectText).toHaveBeenCalledTimes(1);
    expect(calls.set.mock.calls[0]).toEqual([expect.stringContaining(KEY), first, "EX", 3600]);
    // Another workspace's playlist of the same name is another object.
    const other = KEY.replace("/a/", "/b/");
    expect(await readManifest(storage, other, redis)).toContain(other);
    expect(storage.getObjectText).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["there is none", undefined],
    ["it is not connected", redisOf({ status: "reconnecting" }).redis],
    ["it fails", redisOf({ fails: true }).redis],
  ])("reads storage when %s", async (_name, redis) => {
    const storage = storageOf();
    expect(await readManifest(storage, KEY, redis)).toContain("#EXTM3U");
    expect(storage.getObjectText).toHaveBeenCalledTimes(1);
  });

  it("does not wait for a Redis that is not connected", async () => {
    const { redis, calls } = redisOf({ status: "connecting" });
    await readManifest(storageOf(), KEY, redis);
    expect(calls.get).not.toHaveBeenCalled();
    expect(calls.set).not.toHaveBeenCalled();
  });

  it("keeps no answer that failed, was empty or is too large to be a playlist", async () => {
    const { redis, kept } = redisOf();
    await expect(readManifest({ getObjectText: async () => { throw new Error("NoSuchKey"); } }, KEY, redis)).rejects.toThrow("NoSuchKey");
    await readManifest({ getObjectText: async () => "" }, KEY, redis);
    await readManifest({ getObjectText: async () => "x".repeat(2_000_000) }, KEY, redis);
    expect(kept.size).toBe(0);
  });
});
