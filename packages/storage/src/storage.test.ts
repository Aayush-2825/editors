import { describe, expect, it } from "vitest";
import {
  buildDerivedPrefix,
  buildOriginalVideoKey,
  buildPreviewPrefix,
  derivedKeyDirectory,
  isWorkspaceDerivedKey,
  isSafeRelativePath,
  isWorkspaceObjectKey,
  getQuantizedPresignTtl,
  isPreviewObjectKey,
} from "./index.js";

describe("@repo/storage key builders and presign TTL", () => {
  it("separates billed originals from excluded preview prefixes", () => {
    const original = buildOriginalVideoKey("ws-1", "asset-1", 2, "Hero Cut (Final).mp4");
    expect(original).toBe("workspaces/ws-1/originals/asset-1/v2/Hero-Cut-Final-.mp4");
    expect(isPreviewObjectKey(original)).toBe(false);

    const preview = `${buildPreviewPrefix("ws-1", "asset-1", 2)}/master.m3u8`;
    expect(preview).toBe("workspaces/ws-1/previews/asset-1/v2/master.m3u8");
    expect(isPreviewObjectKey(preview)).toBe(true);
  });

  it("caps a quantized presign at 900s (15 min), counted from a moment that has passed", () => {
    const { signingDate, expiresIn } = getQuantizedPresignTtl();
    expect(expiresIn).toBe(900);
    expect(signingDate.getTime()).toBeLessThanOrEqual(Date.now());
    expect(signingDate.getTime() % 300_000).toBe(0);
  });

  it("builds the derived prefix from workspace, version and pipeline version", () => {
    expect(buildDerivedPrefix("ws-1", "ver-1")).toBe("workspaces/ws-1/derived/ver-1/p2");
    // What the last pipeline made stays where it is, and readable.
    const p1 = `${buildDerivedPrefix("ws-1", "ver-1", "p1")}/master.m3u8`;
    expect(p1).toBe("workspaces/ws-1/derived/ver-1/p1/master.m3u8");
    expect(isWorkspaceDerivedKey(p1, "ws-1")).toBe(true);
  });

  it("accepts only plain derived keys of the same workspace", () => {
    const ok = `${buildDerivedPrefix("ws-1", "ver-1")}/master.m3u8`;
    expect(isWorkspaceDerivedKey(ok, "ws-1")).toBe(true);
    expect(derivedKeyDirectory(ok)).toBe("workspaces/ws-1/derived/ver-1/p2");
    expect(isWorkspaceDerivedKey(ok, "ws-2")).toBe(false);
    expect(isWorkspaceDerivedKey(ok, "ws-")).toBe(false);
    expect(isWorkspaceDerivedKey("workspaces/ws-2/derived/ver-9/p1/master.m3u8", "ws-1")).toBe(false);
    expect(isWorkspaceDerivedKey("workspaces/ws-1/previews/a/v1/master.m3u8", "ws-1")).toBe(false);
    expect(isWorkspaceDerivedKey("workspaces/ws-1/derived/../../ws-2/derived/v/p1/master.m3u8", "ws-1")).toBe(false);
    expect(isWorkspaceDerivedKey("workspaces/ws-1/derived//x/master.m3u8", "ws-1")).toBe(false);
    expect(isWorkspaceDerivedKey("workspaces/ws-1/derived/v\\..\\x", "ws-1")).toBe(false);
    expect(isWorkspaceDerivedKey(null, "ws-1")).toBe(false);
    expect(isWorkspaceDerivedKey("", "ws-1")).toBe(false);
  });

  it("accepts any plain key under this workspace root, and nothing else", () => {
    expect(isWorkspaceObjectKey("workspaces/ws-1/uploads/s/original", "ws-1")).toBe(true);
    expect(isWorkspaceObjectKey("workspaces/ws-2/uploads/s/original", "ws-1")).toBe(false);
    expect(isWorkspaceObjectKey("workspaces/ws-1/../ws-2/x", "ws-1")).toBe(false);
    expect(isWorkspaceObjectKey("originals/x", "ws-1")).toBe(false);
    expect(isWorkspaceObjectKey(undefined, "ws-1")).toBe(false);
  });

  it.each(["%2e%2e", "%2E", "%2f", "%2F", "%5c", "%5C"])("rejects the encoded separator or dot %s in a stored key", (bad) => {
    expect(isWorkspaceDerivedKey(`workspaces/ws-1/derived/ver-1/p1/${bad}/master.m3u8`, "ws-1")).toBe(false);
    expect(isWorkspaceObjectKey(`workspaces/ws-1/uploads/s/${bad}original`, "ws-1")).toBe(false);
  });

  it.each(["../x.ts", "a/../x.ts", "a\\x.ts", "a//x.ts", "a?x.ts", "a#x", "%2e%2e/x.ts", "a%2Fx.ts", "a%5Cx.ts", "/abs.ts", "https://evil/x.ts", ""])(
    "isSafeRelativePath rejects %j",
    (rel) => {
      expect(isSafeRelativePath(rel)).toBe(false);
    },
  );

  it.each(["720p.m3u8", "720p_0000.ts", "sprite.jpg", "sub/dir/seg-1.ts"])("isSafeRelativePath accepts %s", (rel) => {
    expect(isSafeRelativePath(rel)).toBe(true);
  });
});
