import { describe, expect, it } from "vitest";
import { MAX_VIDEO_UPLOAD_BYTES } from "./videos.js";
import {
  canonicalContentType,
  contentDisposition,
  createUploadSchema,
  sanitizeFileName,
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
});

describe("sanitizeFileName with astral characters", () => {
  it("drops lone surrogates so contentDisposition cannot throw", () => {
    for (const raw of ["a\uD800b.mp4", "\uDC00x.mp4", "clip\uD83D.mp4"]) {
      const name = sanitizeFileName(raw);
      expect(() => contentDisposition(name)).not.toThrow();
      expect(name).not.toMatch(/[\uD800-\uDFFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    }
  });

  it("truncates by code point: an emoji straddling the limit is dropped whole", () => {
    for (let pad = 190; pad <= 200; pad++) {
      const name = sanitizeFileName(`${"a".repeat(pad)}${"😀".repeat(10)}.mp4`);
      expect(() => contentDisposition(name)).not.toThrow();
      expect(name.length).toBeLessThanOrEqual(200);
      expect(name.endsWith(".mp4")).toBe(true);
      expect([...name].every((c) => c.codePointAt(0)! < 0xd800 || c.codePointAt(0)! > 0xdfff)).toBe(true);
    }
  });
});

describe("createUploadSchema size limit", () => {
  const base = { intent: "project_file", projectId: "p-1", fileName: "a.pdf", projectFileKind: "doc" } as const;
  it("accepts 20 GB and refuses one byte more", () => {
    expect(createUploadSchema.safeParse({ ...base, size: MAX_VIDEO_UPLOAD_BYTES }).success).toBe(true);
    expect(createUploadSchema.safeParse({ ...base, size: MAX_VIDEO_UPLOAD_BYTES + 1 }).success).toBe(false);
  });
});
