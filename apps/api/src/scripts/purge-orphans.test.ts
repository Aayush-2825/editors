import { createFakeStorage } from "@repo/storage/testing";
import { describe, expect, it, vi } from "vitest";
import {
  assertPurgeTarget,
  buildReferences,
  findOrphans,
  purgeOrphans,
  type VersionKeyRow,
} from "./purge-orphans.js";

const version: VersionKeyRow = {
  id: "ver-1",
  workspaceId: "ws-1",
  deliverableId: "asset-1",
  versionNumber: 2,
  originalKey: "workspaces/ws-1/originals/asset-1/v2/hero_v2.mp4",
  hlsMasterKey: "workspaces/ws-1/previews/asset-1/v2/master.m3u8",
  posterKey: "workspaces/ws-1/previews/asset-1/v2/poster.jpg",
  vttSpriteKey: "workspaces/ws-1/previews/asset-1/v2/sprites.vtt",
};

const obj = (key: string) => ({ key, sizeBytes: 1 });

describe("findOrphans", () => {
  const refs = buildReferences([version], ["workspaces/ws-1/originals/asset-9/v1/uploading.mp4"], []);

  it("keeps legacy originals, previews and in-flight uploads", () => {
    const kept = [
      obj(version.originalKey),
      obj("workspaces/ws-1/previews/asset-1/v2/master.m3u8"),
      obj("workspaces/ws-1/previews/asset-1/v2/720p/seg-0001.ts"),
      obj("workspaces/ws-1/originals/asset-9/v1/uploading.mp4"),
    ];
    expect(findOrphans(kept, refs)).toEqual([]);
  });

  it("keeps v1.3 derived objects of a known version and the referenced upload key", () => {
    const v13 = buildReferences(
      [{ ...version, originalKey: "workspaces/ws-1/uploads/sess-1/original" }],
      [],
      [],
    );
    expect(
      findOrphans(
        [obj("workspaces/ws-1/uploads/sess-1/original"), obj("workspaces/ws-1/derived/ver-1/p1/master.m3u8")],
        v13,
      ),
    ).toEqual([]);
  });

  it("keeps a project file and its preview, and not those of a file that is gone", () => {
    const files = buildReferences([], [], [{ id: "file-1", objectKey: "workspaces/ws-1/uploads/sess-1/original" }]);
    const gone = [obj("workspaces/ws-1/uploads/sess-2/original"), obj("workspaces/ws-1/derived/file-2/p1/poster.jpg")];
    const kept = [obj("workspaces/ws-1/uploads/sess-1/original"), obj("workspaces/ws-1/derived/file-1/p1/poster.jpg"), obj("workspaces/ws-1/derived/file-1/p1/proxy.mp4")];
    expect(findOrphans([...kept, ...gone], files)).toEqual(gone);
  });

  it("flags unreferenced objects in both layouts, including sibling versions", () => {
    const orphans = [
      obj("workspaces/ws-old/originals/asset-x/v1/cut.mp4"),
      obj("workspaces/ws-1/previews/asset-1/v1/master.m3u8"),
      obj("workspaces/ws-1/previews/asset-1/v22/master.m3u8"),
      obj("workspaces/ws-1/uploads/sess-gone/original"),
      obj("workspaces/ws-1/derived/ver-gone/p1/master.m3u8"),
    ];
    expect(findOrphans(orphans, refs)).toEqual(orphans);
  });
});

describe("assertPurgeTarget", () => {
  it("allows local MinIO without confirmation", () => {
    expect(() =>
      assertPurgeTarget({ endpoint: "http://localhost:9000", bucket: "media", confirmedBucket: null }),
    ).not.toThrow();
  });

  it("requires the bucket name for a remote endpoint", () => {
    const remote = { endpoint: "https://acct.r2.cloudflarestorage.com", bucket: "media" };
    expect(() => assertPurgeTarget({ ...remote, confirmedBucket: null })).toThrow(/--bucket=media/);
    expect(() => assertPurgeTarget({ ...remote, confirmedBucket: "other" })).toThrow();
    expect(() => assertPurgeTarget({ ...remote, confirmedBucket: "media" })).not.toThrow();
  });
});

describe("purgeOrphans", () => {
  const NOW = new Date("2026-12-26T12:00:00Z");
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const ago = (ms: number) => new Date(NOW.getTime() - ms);
  const none = { versions: [], reservationKeys: [], projectFiles: [] };
  const upload = (n: number) => `workspaces/ws-1/uploads/sess-${n}/original`;
  const run = (storage: ReturnType<typeof createFakeStorage>, over: Partial<Parameters<typeof purgeOrphans>[0]> = {}) =>
    purgeOrphans({ storage, loadRows: async () => none, apply: true, now: NOW, log: () => undefined, ...over });

  it("deletes what nobody names once it is a day old, and nothing younger", async () => {
    const storage = createFakeStorage();
    const ages = [5 * MINUTE, 24 * HOUR - 1, 24 * HOUR, 30 * 24 * HOUR];
    ages.forEach((age, n) => storage.finalize(upload(n), { contentLength: 10, lastModified: ago(age) }));
    expect(await run(storage)).toMatchObject({ orphans: 2, bytes: 20, young: 2 });
    expect(storage.deleted.sort()).toEqual([upload(2), upload(3)]);
  });

  it("leaves an object whose age it is not told", async () => {
    const storage = createFakeStorage();
    storage.finalize(upload(1), { lastModified: undefined });
    expect(await run(storage)).toMatchObject({ orphans: 0, young: 1 });
    expect(storage.deleted).toEqual([]);
  });

  it("asks for the rows after it has the whole list, so that one written meanwhile counts", async () => {
    const storage = createFakeStorage();
    storage.finalize(upload(1), { lastModified: ago(48 * HOUR) });
    const { listObjects } = storage;
    let isListed = false;
    storage.listObjects = async function* (prefix) {
      yield* listObjects(prefix);
      // The version is recorded while the bucket is still being read.
      isListed = true;
    };
    const loadRows = vi.fn(async () => (isListed ? { ...none, versions: [{ ...version, originalKey: upload(1) }] } : none));
    await run(storage, { loadRows });
    expect(loadRows).toHaveBeenCalledTimes(1);
    expect(storage.deleted).toEqual([]);
  });

  it("aborts an upload open for two days, a day longer than a session lives", async () => {
    const storage = createFakeStorage();
    storage.startMultipart(upload(1), "old", ago(48 * HOUR));
    storage.startMultipart(upload(2), "running", ago(23 * HOUR));
    storage.startMultipart(upload(3), "ageless", null);
    expect(await run(storage)).toMatchObject({ multiparts: 1 });
    expect(storage.aborted).toEqual([{ key: upload(1), uploadId: "old" }]);
  });

  it("goes on past an upload that ended meanwhile", async () => {
    const storage = createFakeStorage();
    for (const n of [1, 2]) storage.startMultipart(upload(n), `old-${n}`, ago(72 * HOUR));
    const { abortMultipartUpload } = storage;
    storage.abortMultipartUpload = async (key, uploadId) => {
      if (uploadId === "old-1") throw Object.assign(new Error("gone"), { name: "NoSuchUpload" });
      return abortMultipartUpload(key, uploadId);
    };
    await run(storage);
    expect(storage.aborted.map(({ uploadId }) => uploadId)).toEqual(["old-2"]);
  });

  it("touches nothing without --apply", async () => {
    const storage = createFakeStorage();
    storage.finalize(upload(1), { lastModified: ago(48 * HOUR) });
    storage.startMultipart(upload(2), "old", ago(72 * HOUR));
    expect(await run(storage, { apply: false })).toMatchObject({ orphans: 1, multiparts: 1 });
    expect([storage.deleted, storage.aborted]).toEqual([[], []]);
  });
});
