import { describe, expect, it } from "vitest";
import {
  assertPurgeTarget,
  buildReferences,
  findOrphans,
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
