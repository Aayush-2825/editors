/** What the client sends to S3, and how long it waits for an answer. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { S3Client } from "@aws-sdk/client-s3";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStorageClient, DERIVED_CACHE_CONTROL } from "./index.js";

const config = { endpoint: "http://127.0.0.1:9", region: "auto", bucket: "b", accessKeyId: "k", secretAccessKey: "s" };
afterEach(() => vi.restoreAllMocks());

/** Answers every command and keeps its input. */
function answer(reply: (name: string) => unknown = () => ({})) {
  const sent: Array<{ name: string; input: Record<string, unknown> }> = [];
  vi.spyOn(S3Client.prototype, "send").mockImplementation((async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
    const body = command.input.Body as { destroy?: () => void } | undefined;
    body?.destroy?.();
    sent.push({ name: command.constructor.name, input: command.input });
    return reply(command.constructor.name);
  }) as never);
  return sent;
}

describe("putObjectFromFile", () => {
  it("sends the caching a derived object is given, and none otherwise", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "storage-put-"));
    try {
      const file = path.join(dir, "seg.ts");
      await writeFile(file, "x");
      const sent = answer();
      const client = createStorageClient(config);
      await client.putObjectFromFile("k1", file, "video/mp2t", DERIVED_CACHE_CONTROL);
      await client.putObjectFromFile("k2", file, "video/mp4");
      expect(DERIVED_CACHE_CONTROL).toBe("private, max-age=31536000, immutable");
      expect(sent.map(({ input }) => [input.Key, input.CacheControl])).toEqual([
        ["k1", "private, max-age=31536000, immutable"],
        ["k2", undefined],
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
