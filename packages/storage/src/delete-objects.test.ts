import { S3Client, type DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStorageClient } from "./client.js";

const client = () => createStorageClient({ endpoint: "http://localhost:9000", region: "auto", bucket: "b", accessKeyId: "test", secretAccessKey: "test" });
afterEach(() => vi.restoreAllMocks());

describe("deleteObjects", () => {
  it("asks for at most 1000 keys at a time", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockImplementation(async () => ({}));
    await client().deleteObjects(Array.from({ length: 2001 }, (_, n) => `k${n}`));
    expect(send.mock.calls.map(([command]) => (command as DeleteObjectsCommand).input.Delete!.Objects!.length)).toEqual([1000, 1000, 1]);
  });

  it("fails when an object could not be deleted, so that its row is kept", async () => {
    vi.spyOn(S3Client.prototype, "send").mockImplementation(async () => ({ Errors: [{ Key: "k", Code: "AccessDenied" }] }));
    await expect(client().deleteObjects(["k"])).rejects.toThrow("AccessDenied");
  });
});
