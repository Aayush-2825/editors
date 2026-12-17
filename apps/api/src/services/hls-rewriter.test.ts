import { describe, expect, it } from "vitest";
import { rewriteMasterPlaylist, rewriteVariantPlaylist, rewriteVttSprite } from "./hls-rewriter.js";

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
