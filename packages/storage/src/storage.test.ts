import { describe, expect, it } from "vitest";
import {
  buildOriginalVideoKey,
  buildPreviewPrefix,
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

  it("caps quantized presign TTL at 900s (15 min)", () => {
    const ttl = getQuantizedPresignTtl(900, 300);
    expect(ttl).toBeGreaterThanOrEqual(60);
    expect(ttl).toBeLessThanOrEqual(900);
  });
});
