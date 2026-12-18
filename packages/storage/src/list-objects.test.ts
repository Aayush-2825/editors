import { describe, expect, it, vi } from "vitest";

const pages = [
  { Contents: [{ Key: "workspaces/a/originals/x/v1/a.mp4", Size: 10 }, { Key: undefined }] },
  { Contents: [{ Key: "workspaces/a/previews/x/v1/master.m3u8", Size: 2 }] },
  {},
];
const calls: unknown[] = [];

vi.mock("@aws-sdk/client-s3", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
  return {
    ...actual,
    paginateListObjectsV2: (_config: unknown, input: unknown) => {
      calls.push(input);
      return (async function* () {
        for (const page of pages) yield page;
      })();
    },
  };
});

const { createStorageClient } = await import("./client.js");

describe("listObjects", () => {
  it("yields every keyed object across pages with its size", async () => {
    const client = createStorageClient({
      endpoint: "http://localhost:9000",
      region: "auto",
      bucket: "media",
      accessKeyId: "k",
      secretAccessKey: "s",
    });

    const seen = [];
    for await (const item of client.listObjects("workspaces/")) seen.push(item);

    expect(seen).toEqual([
      { key: "workspaces/a/originals/x/v1/a.mp4", sizeBytes: 10 },
      { key: "workspaces/a/previews/x/v1/master.m3u8", sizeBytes: 2 },
    ]);
    expect(calls).toEqual([{ Bucket: "media", Prefix: "workspaces/" }]);
  });
});
