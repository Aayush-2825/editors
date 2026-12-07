import { describe, expect, it } from "vitest";
import {
  canDeleteVideoAsset,
  canUploadVideoAsset,
  denormalizeExcalidrawElements,
  formatTimecodeMs,
  initiateVideoUploadSchema,
  MAX_VIDEO_UPLOAD_BYTES,
  normalizeExcalidrawElements,
} from "./videos.js";

describe("Phase 3 video contracts & Excalidraw coordinate normalization", () => {
  it("normalizes and denormalizes Excalidraw elements across 16:9 and 9:16 aspect ratios", () => {
    const raw = [
      {
        id: "rect-1",
        type: "rectangle",
        x: 960,
        y: 540,
        width: 480,
        height: 270,
        points: [
          [0, 0],
          [480, 270],
        ],
      },
    ];

    const normalized = normalizeExcalidrawElements(raw, 1920, 1080);
    expect(normalized[0]?.x).toBeCloseTo(0.5);
    expect(normalized[0]?.y).toBeCloseTo(0.5);
    expect(normalized[0]?.width).toBeCloseTo(0.25);
    expect(normalized[0]?.height).toBeCloseTo(0.25);

    const vertical = denormalizeExcalidrawElements(normalized, 1080, 1920);
    expect(vertical[0]?.x).toBe(540);
    expect(vertical[0]?.y).toBe(960);
    expect(vertical[0]?.width).toBe(270);
    expect(vertical[0]?.height).toBe(480);
  });

  it("enforces 20 GB max video upload limit and formats timecodes", () => {
    expect(() =>
      initiateVideoUploadSchema.parse({
        projectId: "proj-1",
        title: "Hero Cut",
        fileName: "hero.mp4",
        fileSizeBytes: MAX_VIDEO_UPLOAD_BYTES + 1,
      }),
    ).toThrow();

    expect(formatTimecodeMs(65_500, 24)).toBe("01:05:12");
  });

  it("enforces RBAC for file/video uploads and deletions", () => {
    expect(canUploadVideoAsset("agency_owner", "reference")).toBe(true);
    expect(canUploadVideoAsset("project_manager", "edit")).toBe(true);
    expect(canUploadVideoAsset("scriptwriter", "reference")).toBe(true);
    expect(canUploadVideoAsset("editor", "edit")).toBe(true);
    expect(canUploadVideoAsset("editor", "reference")).toBe(false);
    expect(canUploadVideoAsset("client_reviewer", "edit")).toBe(false);
    expect(canUploadVideoAsset("client_reviewer", "reference")).toBe(false);

    expect(canDeleteVideoAsset("agency_owner", "u1", "u2")).toBe(true);
    expect(canDeleteVideoAsset("project_manager", "u1", "u2")).toBe(true);
    expect(canDeleteVideoAsset("editor", "u1", "u1")).toBe(true);
    expect(canDeleteVideoAsset("editor", "u1", "u2")).toBe(false);
    expect(canDeleteVideoAsset("scriptwriter", "u1", "u2")).toBe(false);
    expect(canDeleteVideoAsset("client_reviewer", "u1", "u1")).toBe(false);
  });
});
