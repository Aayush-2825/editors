/**
 * A7b: a stored `hls_master_key`, `vtt_sprite_key` or `poster_key` is data. Every playback and
 * share-link media route proves it lies under `workspaces/{this workspace}/derived/` before it reads,
 * rewrites or signs anything, so a poisoned row cannot reach another workspace's objects.
 */
import { createAuth } from "@repo/auth";
import { deliverables, eq, shareLinks, users, versions } from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Redis } from "ioredis";
import { app, cookie, handle, startHarnessWith, stopHarness } from "../test/fixtures.js";
import type { DomainConfig } from "./lib/domain.js";
import { createVideoRoutes } from "./routes/videos.js";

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

/** The video routes once more under `/cached`, with a Redis that is a map. */
const kept = new Map<string, string>();
const redis = { status: "ready", get: async (key: string) => kept.get(key) ?? null, set: async (key: string, value: string) => (kept.set(key, value), "OK") } as unknown as Redis;
const domainConfig: DomainConfig = {
  nodeEnv: "test",
  rootDomain: "localhost",
  appDomain: "localhost",
  apiDomain: "localhost",
  realtimeDomain: "localhost",
  appUrl: "http://localhost:3000",
  apiUrl: "http://localhost:4000",
};

beforeAll(async () => {
  await startHarnessWith((server) => {
    const auth = createAuth({
      db: handle.db,
      secret: "tenant-isolation-test-secret-0123456789",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      nodeEnv: "test",
      sendEmail: async () => undefined,
    });
    void server.register(createVideoRoutes({ db: handle.db, auth, domainConfig, storage: fake as StorageClient, redis }), { prefix: "/cached" });
  }, fake as StorageClient);
}, 60_000);
afterAll(stopHarness);
beforeEach(() => {
  fake.objects.clear();
  kept.clear();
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

describe("playlists kept in Redis", () => {
  const cached = (url: string, as = cookie) =>
    app.inject({ method: "GET", url: `/cached/api/v1/workspace/videos/versions/version-a${url}`, headers: { ...HEADERS, cookie: as } });
  const FILES = ["/hls/master.m3u8", "/hls/720p.m3u8", "/sprites.vtt"];

  it("are read from storage once, kept unsigned, and never kept by a browser", async () => {
    store(OWN);
    await point({ hls: `${OWN}/master.m3u8`, vtt: `${OWN}/sprites.vtt` });
    const read = vi.spyOn(fake, "getObjectText");
    for (const url of [...FILES, ...FILES]) {
      const response = await cached(url);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.body).toBe((await workspace(url)).body);
    }
    expect(read.mock.calls.length - FILES.length * 2).toBe(FILES.length);
    // What is kept is the file as it is stored: no address that opens something.
    expect([...kept.values()].sort()).toEqual([MASTER, VARIANT, VTT].sort());
  });

  it("are not for someone who may no longer see the version, though they are kept", async () => {
    store(OWN);
    await point({ hls: `${OWN}/master.m3u8`, vtt: `${OWN}/sprites.vtt` });
    for (const url of FILES) expect((await cached(url)).statusCode).toBe(200);
    for (const url of FILES) expect((await cached(url, "")).statusCode).toBe(401);
    await handle.db.update(versions).set({ deletedAt: new Date(), purgeAfter: new Date(Date.now() + 86_400_000) }).where(eq(versions.id, "version-a"));
    try {
      for (const url of FILES) expect((await cached(url)).statusCode).toBe(404);
    } finally {
      await handle.db.update(versions).set({ deletedAt: null, purgeAfter: null }).where(eq(versions.id, "version-a"));
    }
  });
});

describe("original key validation", () => {
  const FOREIGN_ORIGINAL = "workspaces/b/uploads/00000000-0000-4000-8000-0000000000b1/original";
  const OWN_ORIGINAL = "workspaces/a/uploads/00000000-0000-4000-8000-0000000000a1/original";

  async function setOriginal(key: string) {
    await handle.db
      .update(versions)
      .set({ originalKey: key, clientDownloadEnabled: true, originalFileName: "cut.mp4", processingStatus: "ready" })
      .where(eq(versions.id, "version-a"));
    await handle.db.update(shareLinks).set({ canDownload: true }).where(eq(shareLinks.id, "link-a"));
  }

  it("signs this workspace's original on every download route", async () => {
    await setOriginal(OWN_ORIGINAL);
    const own = await workspace("/download");
    expect(own.statusCode, own.body).toBe(200);
    expect((own.json() as { downloadUrl: string }).downloadUrl).toContain(encodeURIComponent(OWN_ORIGINAL));
    const shared = await app.inject({ method: "GET", url: "/api/v1/share/token-a/versions/version-a/download" });
    expect(shared.statusCode, shared.body).toBe(200);
    const folder = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/projects/project-a/folders/download",
      headers: { ...HEADERS, cookie },
    });
    expect(folder.statusCode, folder.body).toBe(200);
    expect((folder.json() as { files: unknown[] }).files).toHaveLength(1);
  });

  it.each([
    ["another workspace", FOREIGN_ORIGINAL],
    ["a traversal", "workspaces/a/../b/uploads/x/original"],
    ["an encoded traversal", "workspaces/a/uploads/%2e%2e/%2e%2e/b/original"],
    ["a key outside workspaces/", "a/cut.mp4"],
  ])("refuses to sign an original that points at %s", async (_name, key) => {
    await setOriginal(key);
    const sign = vi.spyOn(fake, "presignGetObject");

    const single = await workspace("/download");
    expect(single.statusCode, single.body).toBe(404);
    expect(single.json()).toMatchObject({ code: "MEDIA_UNAVAILABLE" });

    const shared = await app.inject({ method: "GET", url: "/api/v1/share/token-a/versions/version-a/download" });
    expect(shared.statusCode, shared.body).toBe(404);
    expect(shared.json()).toMatchObject({ code: "MEDIA_UNAVAILABLE" });

    // The folder download leaves the file out rather than signing it.
    const folder = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/projects/project-a/folders/download",
      headers: { ...HEADERS, cookie },
    });
    expect(folder.statusCode, folder.body).toBe(200);
    expect(folder.json()).toEqual({ files: [] });
    expect(sign).not.toHaveBeenCalled();
  });

  it("never deletes an object outside this workspace when a version is deleted", async () => {
    const owner = (await handle.db.select().from(users).where(eq(users.email, "maya@starship.test")))[0]!;
    await handle.db.insert(deliverables).values({ id: "asset-poison", workspaceId: "a", projectId: "project-a", name: "Poison", createdById: owner.id });
    await handle.db.insert(versions).values({
      id: "version-poison",
      workspaceId: "a",
      deliverableId: "asset-poison",
      versionNumber: 1,
      originalKey: FOREIGN_ORIGINAL,
      hlsMasterKey: `${FOREIGN}/master.m3u8`,
      posterKey: `${FOREIGN}/poster.jpg`,
      vttSpriteKey: `${FOREIGN}/sprites.vtt`,
      uploadedBy: owner.id,
      processingStatus: "ready",
    });
    await handle.db.update(deliverables).set({ currentVersionId: "version-poison" }).where(eq(deliverables.id, "asset-poison"));
    const del = await app.inject({
      method: "DELETE",
      url: "/api/v1/workspace/videos/versions/version-poison",
      headers: { ...HEADERS, cookie },
    });
    expect(del.statusCode, del.body).toBe(200);
    expect(fake.deleted).not.toContain(FOREIGN_ORIGINAL);
    expect(fake.deleted.filter((key) => key.startsWith("workspaces/b/"))).toEqual([]);
  });

  it("keeps the files of a deleted version for the purge", async () => {
    const owner = (await handle.db.select().from(users).where(eq(users.email, "maya@starship.test")))[0]!;
    await handle.db.insert(deliverables).values({ id: "asset-own", workspaceId: "a", projectId: "project-a", name: "Own", createdById: owner.id });
    await handle.db.insert(versions).values({
      id: "version-own",
      workspaceId: "a",
      deliverableId: "asset-own",
      versionNumber: 1,
      originalKey: OWN_ORIGINAL,
      hlsMasterKey: `${OWN}/master.m3u8`,
      uploadedBy: owner.id,
      processingStatus: "ready",
    });
    await handle.db.update(deliverables).set({ currentVersionId: "version-own" }).where(eq(deliverables.id, "asset-own"));
    fake.deleted.length = 0;
    const del = await app.inject({
      method: "DELETE",
      url: "/api/v1/workspace/videos/versions/version-own",
      headers: { ...HEADERS, cookie },
    });
    expect(del.statusCode, del.body).toBe(200);
    // The worker removes them with the row, after thirty days.
    expect(fake.deleted).toEqual([]);
  });
});
