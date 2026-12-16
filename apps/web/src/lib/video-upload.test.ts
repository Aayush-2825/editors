import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let signRequest: ((r: Record<string, unknown>) => Promise<unknown>) | undefined;
let failUpload = false;

vi.mock("@uppy/core", () => ({
  default: class {
    use(_plugin: unknown, options: { signRequest: typeof signRequest }) {
      signRequest = options.signRequest;
      return this;
    }
    on() {}
    addFile() {}
    cancelAll() {}
    destroy() {}
    async upload() {
      await signRequest!({ method: "POST", key: "k" });
      await signRequest!({ method: "PUT", key: "k", uploadId: "mpu", partNumber: 1 });
      await signRequest!({ method: "PUT", key: "k", uploadId: "mpu", partNumber: 2 });
      return failUpload ? { failed: [{ error: "part failed" }] } : { failed: [] };
    }
  },
}));
vi.mock("@uppy/aws-s3", () => ({ default: class {} }));
vi.mock("./api-client", () => ({
  ApiClientError: class extends Error {
    code = "";
  },
  api: {
    createUpload: vi.fn(async (_body: unknown, key: string) => {
      calls.push(`create:${key}`);
      return { id: "s1", objectKey: "k", partSizeBytes: 33554432 };
    }),
    markUploadStarted: vi.fn(async (_id: string, uploadId: string) => void calls.push(`started:${uploadId}`)),
    signUpload: vi.fn(async (_id: string, r: { method: string; partNumber?: number }) => {
      calls.push(`sign:${r.method}${r.partNumber ?? ""}`);
      return { url: "https://storage.test/x" };
    }),
    completeUpload: vi.fn(async () => {
      calls.push("complete");
      return { status: "completed", actualBytes: 1, result: { kind: "version", versionId: "v1" } };
    }),
    abortUpload: vi.fn(async () => void calls.push("abort")),
  },
}));

import { uploadFile } from "./video-upload";

const file = new File(["x"], "cut.mp4", { type: "video/mp4" });
const target = { intent: "new_deliverable", projectId: "p", newDeliverableName: "Cut" } as const;

beforeEach(() => {
  calls.length = 0;
  failUpload = false;
});

describe("uploadFile", () => {
  it("tells the API about the multipart id once, before the first request that carries it, then completes", async () => {
    const result = await uploadFile({ file, target, idempotencyKey: "key-1" });
    expect(result).toMatchObject({ kind: "version" });
    expect(calls).toEqual(["create:key-1", "sign:POST", "started:mpu", "sign:PUT1", "sign:PUT2", "complete"]);
  });

  it("aborts the session when a part fails and never completes", async () => {
    failUpload = true;
    await expect(uploadFile({ file, target })).rejects.toThrow("part failed");
    expect(calls).toContain("abort");
    expect(calls).not.toContain("complete");
  });
});
