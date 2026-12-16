/**
 * A7b: a stored `hls_master_key`, `vtt_sprite_key` or `poster_key` is data. Every playback and
 * share-link media route proves it lies under `workspaces/{this workspace}/derived/` before it reads,
 * rewrites or signs anything, so a poisoned row cannot reach another workspace's objects.
 */
import { eq, versions } from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app, cookie, handle, startHarnessWith, stopHarness } from "../test/fixtures.js";

const fake = createFakeStorage();
const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
const MASTER = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2950000\n720p.m3u8\n";
const VARIANT = "#EXTM3U\n#EXTINF:4.0,\n720p_0000.ts\n#EXT-X-ENDLIST\n";
const VTT = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nsprite.jpg#xywh=0,0,160,90\n";

const OWN = "workspaces/a/derived/version-a/p1";
const FOREIGN = "workspaces/b/derived/version-b/p1";

const workspace = (url: string) =>
  app.inject({ method: "GET", url: `/api/v1/workspace/videos/versions/version-a${url}`, headers: { ...HEADERS, cookie } });
const share = (url: string) => app.inject({ method: "GET", url: `/api/v1/share/token-a/hls/version-a${url}` });

function store(prefix: string) {
  fake.objects.set(`${prefix}/master.m3u8`, { contentLength: 1, contentType: "x", eTag: null, body: MASTER });
  fake.objects.set(`${prefix}/720p.m3u8`, { contentLength: 1, contentType: "x", eTag: null, body: VARIANT });
  fake.objects.set(`${prefix}/sprites.vtt`, { contentLength: 1, contentType: "x", eTag: null, body: VTT });
}

async function point(keys: { hls: string | null; vtt: string | null }) {
  await handle.db
    .update(versions)
    .set({ hlsMasterKey: keys.hls, vttSpriteKey: keys.vtt, posterKey: null })
    .where(eq(versions.id, "version-a"));
}

beforeAll(async () => {
  await startHarnessWith(undefined, fake as StorageClient);
}, 60_000);
afterAll(stopHarness);
beforeEach(() => {
  fake.objects.clear();
  vi.restoreAllMocks();
});

describe("derived key validation on playback routes", () => {
  it("serves a key under this workspace's derived folder, signing siblings in the same folder", async () => {
    store(OWN);
    await point({ hls: `${OWN}/master.m3u8`, vtt: `${OWN}/sprites.vtt` });

    const master = await workspace("/hls/master.m3u8");
    expect(master.statusCode, master.body).toBe(200);
    const variant = await workspace("/hls/720p.m3u8");
    expect(variant.statusCode, variant.body).toBe(200);
    expect(variant.body).toContain(encodeURIComponent(`${OWN}/720p_0000.ts`));
    const vtt = await workspace("/sprites.vtt");
    expect(vtt.statusCode, vtt.body).toBe(200);
    expect(vtt.body).toContain(encodeURIComponent(`${OWN}/sprite.jpg`));

    expect((await share("/master.m3u8")).statusCode).toBe(200);
    const sharedVariant = await share("/720p.m3u8");
    expect(sharedVariant.statusCode, sharedVariant.body).toBe(200);
    expect(sharedVariant.body).toContain(encodeURIComponent(`${OWN}/720p_0000.ts`));
  });

  it.each([
    ["another workspace's derived folder", `${FOREIGN}/master.m3u8`, `${FOREIGN}/sprites.vtt`],
    ["the legacy previews layout", "workspaces/a/previews/asset-a/v1/master.m3u8", "workspaces/a/previews/asset-a/v1/sprites.vtt"],
    ["a traversal into another workspace", "workspaces/a/derived/../../b/derived/version-b/p1/master.m3u8", "workspaces/a/derived/../../b/derived/version-b/p1/sprites.vtt"],
    ["a sibling workspace id sharing a prefix", "workspaces/a/derivedX/version-a/p1/master.m3u8", "workspaces/a/derivedX/version-a/p1/sprites.vtt"],
  ])("refuses a stored key pointing at %s, before any storage read", async (_name, hls, vtt) => {
    store(FOREIGN);
    store("workspaces/a/previews/asset-a/v1");
    await point({ hls, vtt });
    const read = vi.spyOn(fake, "getObjectText");
    const sign = vi.spyOn(fake, "presignGetObject");

    for (const response of [
      await workspace("/hls/master.m3u8"),
      await workspace("/hls/720p.m3u8"),
      await workspace("/sprites.vtt"),
      await share("/master.m3u8"),
      await share("/720p.m3u8"),
    ]) {
      expect(response.statusCode, response.body).toBe(404);
      expect(response.json()).toMatchObject({ code: "MEDIA_UNAVAILABLE" });
    }
    expect(read).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
  });
});
