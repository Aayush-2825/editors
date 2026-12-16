import { describe, expect, it } from "vitest";
import {
  canonicalContentType,
  contentDisposition,
  sanitizeFileName,
  uploadObjectKey,
  uploadPartSizeBytes,
  uploadTotalParts,
} from "./uploads.js";

describe("sanitizeFileName", () => {
  it("removes path separators and control characters", () => {
    expect(sanitizeFileName("../../etc/passwd")).toBe("-..-etc-passwd");
    expect(sanitizeFileName("a/b\\c.mp4")).toBe("a-b-c.mp4");
    expect(sanitizeFileName("cut\r\nSet-Cookie: x=1.mp4")).toBe("cutSet-Cookie: x=1.mp4");
    expect(sanitizeFileName("\u0000\u0007.mp4")).toBe("mp4");
  });
  it("limits the length and keeps the extension", () => {
    const out = sanitizeFileName(`${"a".repeat(500)}.mov`);
    expect(out.length).toBe(200);
    expect(out.endsWith(".mov")).toBe(true);
  });
  it("never answers an empty name", () => {
    expect(sanitizeFileName("   ")).toBe("file");
    expect(sanitizeFileName("///")).toBe("-");
  });
});

describe("contentDisposition", () => {
  it("cannot inject a header or break out of the quotes", () => {
    const header = contentDisposition('x".mp4\r\nX-Evil: 1');
    expect(header).not.toMatch(/[\r\n]/);
    expect(header.split('"').length).toBe(3);
    expect(header).toContain("filename*=UTF-8''");
  });
  it("encodes non-ASCII names", () => {
    expect(contentDisposition("é.mp4")).toContain("filename*=UTF-8''%C3%A9.mp4");
  });
});

describe("canonicalContentType", () => {
  it("fixes the type from the extension", () => {
    expect(canonicalContentType("new_version", "a.MKV", "")).toBe("video/x-matroska");
    expect(canonicalContentType("new_version", "a.avi", "video/avi")).toBe("video/x-msvideo");
    expect(canonicalContentType("new_version", "a.mp4", "image/png")).toBeNull();
    expect(canonicalContentType("new_version", "notes.pdf", "application/pdf")).toBeNull();
    expect(canonicalContentType("project_file", "notes.pdf", "anything")).toBe("application/octet-stream");
  });
});

describe("parts and keys", () => {
  it("keeps parts within the S3 limit", () => {
    expect(uploadPartSizeBytes(1)).toBe(32 * 1024 * 1024);
    expect(uploadTotalParts(1)).toBe(1);
    expect(uploadTotalParts(20_000_000_000)).toBeLessThanOrEqual(10_000);
  });
  it("is workspace-prefixed and holds no file name", () => {
    expect(uploadObjectKey("w", "s")).toBe("workspaces/w/uploads/s/original");
  });
});
