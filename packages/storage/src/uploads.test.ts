import { describe, expect, it } from "vitest";
import { assertUnderSessionPrefix, buildUploadObjectKey, isSessionObjectKey } from "./keys.js";
import { createStorageClient } from "./client.js";

const WS = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-8222-222222222222";

describe("upload keys", () => {
  it("are workspace-prefixed and hold no file name or version number", () => {
    expect(buildUploadObjectKey(WS, SID)).toBe(`workspaces/${WS}/uploads/${SID}/original`);
    expect(isSessionObjectKey(buildUploadObjectKey(WS, SID), WS, SID)).toBe(true);
    expect(isSessionObjectKey(buildUploadObjectKey("other", SID), WS, SID)).toBe(false);
  });
  it("refuse a key outside the session prefix", () => {
    expect(() => assertUnderSessionPrefix([buildUploadObjectKey(WS, SID)], WS, SID)).not.toThrow();
    expect(() => assertUnderSessionPrefix([`workspaces/${WS}/uploads/other/original`], WS, SID)).toThrow();
    expect(() => assertUnderSessionPrefix([`workspaces/${WS}/uploads/${SID}/../x`], WS, SID)).toThrow();
    expect(() => assertUnderSessionPrefix([`workspaces/${WS}/originals/a/v1/x.mp4`], WS, SID)).toThrow();
  });
});

describe("presignMultipartRequest", () => {
  const client = createStorageClient({
    endpoint: "http://localhost:9000",
    region: "auto",
    bucket: "b",
    accessKeyId: "k",
    secretAccessKey: "s",
  });
  const key = buildUploadObjectKey(WS, SID);

  it("binds Content-Type into CreateMultipartUpload and returns the header", async () => {
    const out = await client.presignMultipartRequest({ method: "POST", key, contentType: "video/mp4", expiresInSeconds: 600 });
    expect(out?.headers).toEqual({ "Content-Type": "video/mp4" });
    const url = new URL(out!.url);
    expect(url.searchParams.get("uploads")).not.toBeNull();
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toContain("content-type");
    expect(Number(url.searchParams.get("X-Amz-Expires"))).toBe(600);
  });
  it("signs the five multipart operations and nothing else", async () => {
    const part = await client.presignMultipartRequest({ method: "PUT", key, uploadId: "u", partNumber: 2, expiresInSeconds: 600 });
    expect(new URL(part!.url).searchParams.get("partNumber")).toBe("2");
    expect(await client.presignMultipartRequest({ method: "GET", key, uploadId: "u", expiresInSeconds: 600 })).not.toBeNull();
    expect(await client.presignMultipartRequest({ method: "POST", key, uploadId: "u", expiresInSeconds: 600 })).not.toBeNull();
    expect(await client.presignMultipartRequest({ method: "DELETE", key, uploadId: "u", expiresInSeconds: 600 })).not.toBeNull();
    // PutObject, GetObject and DeleteObject have no uploadId.
    expect(await client.presignMultipartRequest({ method: "PUT", key, expiresInSeconds: 600 })).toBeNull();
    expect(await client.presignMultipartRequest({ method: "GET", key, expiresInSeconds: 600 })).toBeNull();
    expect(await client.presignMultipartRequest({ method: "DELETE", key, expiresInSeconds: 600 })).toBeNull();
    expect(await client.presignMultipartRequest({ method: "GET", key, uploadId: "u", partNumber: 1, expiresInSeconds: 600 })).toBeNull();
  });
});
