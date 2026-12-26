/** What the client sends to S3, and how long it waits for an answer. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { S3Client } from "@aws-sdk/client-s3";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStorageClient, DERIVED_CACHE_CONTROL, getQuantizedPresignTtl } from "./index.js";

const config = { endpoint: "http://127.0.0.1:9", region: "auto", bucket: "b", accessKeyId: "k", secretAccessKey: "s" };
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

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

describe("addresses signed for a window", () => {
  const client = createStorageClient(config);
  const at = (iso: string) => vi.useFakeTimers({ now: new Date(iso), toFake: ["Date"] });
  const sign = (as?: Parameters<typeof client.presignGetObject>[2]) => client.presignGetObject("workspaces/a/derived/v/p2/480p_0000.ts", getQuantizedPresignTtl(), as);
  const endOf = (url: string) => {
    const q = new URL(url).searchParams;
    const [, y, mo, d, h, mi, s] = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(q.get("X-Amz-Date")!)!;
    return Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +s!) + Number(q.get("X-Amz-Expires")) * 1000;
  };

  it("are the same, to the byte, for five minutes, and new in the next five", async () => {
    at("2026-12-26T10:05:00.000Z");
    const first = await sign();
    at("2026-12-26T10:07:31.250Z");
    expect(await sign()).toBe(first);
    at("2026-12-26T10:09:59.999Z");
    expect(await sign()).toBe(first);
    at("2026-12-26T10:10:00.000Z");
    expect(await sign()).not.toBe(first);
  });

  it.each(["2026-12-26T10:05:00.000Z", "2026-12-26T10:07:31.250Z", "2026-12-26T10:09:59.999Z"])(
    "live between ten and fifteen minutes from %s, and no longer",
    async (now) => {
      at(now);
      const url = await sign();
      expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe("900");
      const left = (endOf(url) - Date.now()) / 1000;
      expect(left).toBeGreaterThanOrEqual(600);
      expect(left).toBeLessThanOrEqual(900);
    },
  );

  it("say how to show the object too", async () => {
    at("2026-12-26T10:05:00.000Z");
    const url = new URL(await sign({ inlineAs: "image/webp" }));
    expect(url.searchParams.get("response-content-type")).toBe("image/webp");
  });

  it("are asked for: a number of seconds still counts from the request", async () => {
    at("2026-12-26T10:07:31.000Z");
    const url = await client.presignGetObject("k", 300, "cut.mp4");
    expect(new URL(url).searchParams.get("X-Amz-Date")).toBe("20261226T100731Z");
    expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe("300");
  });
});

describe("a storage that stops answering", () => {
  async function against(listener: RequestListener, use: (client: ReturnType<typeof createStorageClient>) => Promise<void>) {
    const server = createServer(listener);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      await use(createStorageClient({ ...config, endpoint, timeouts: { connectMs: 200, idleMs: 200 }, maxAttempts: 1 }));
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }

  it("fails the request that gets no answer", async () => {
    await against(
      () => undefined,
      async (client) => void (await expect(client.getObjectText("k")).rejects.toThrow(/tim(ed? ?out|eout)/i)),
    );
  }, 5_000);

  it("fails the download that stalls half-way", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "storage-stall-"));
    try {
      await against(
        (_request, response) => void (response.writeHead(200, { "content-length": "100" }), response.write("half")),
        async (client) => void (await expect(client.getObjectToFile("k", path.join(dir, "f"))).rejects.toThrow()),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 5_000);

  it("does not cut off a slow one that keeps coming", async () => {
    await against(
      (_request, response) => {
        response.writeHead(200, { "content-length": "8" });
        let sent = 0;
        const timer = setInterval(() => {
          response.write("x");
          if (++sent < 8) return;
          clearInterval(timer);
          response.end();
        }, 80);
      },
      async (client) => void (await expect(client.getObjectText("k")).resolves.toBe("xxxxxxxx")),
    );
  }, 5_000);
});

describe("what the listings say of age", () => {
  const then = new Date("2026-12-20T08:00:00Z");

  it("gives each object the time it was stored", async () => {
    answer((name) => (name === "ListObjectsV2Command" ? { Contents: [{ Key: "a", Size: 3, LastModified: then }, { Key: "b", Size: 4 }] } : {}));
    const found = [];
    for await (const object of createStorageClient(config).listObjects("workspaces/")) found.push(object);
    expect(found).toEqual([{ key: "a", sizeBytes: 3, lastModified: then }, { key: "b", sizeBytes: 4, lastModified: undefined }]);
  });

  it("gives each open upload the time it began", async () => {
    answer(() => ({ Uploads: [{ Key: "a", UploadId: "1", Initiated: then }] }));
    expect(await createStorageClient(config).listMultipartUploads("workspaces/")).toEqual([{ key: "a", uploadId: "1", initiated: then }]);
  });
});

describe("ensureAbortIncompleteMultipart", () => {
  const OURS = { ID: "abort-incomplete-multipart", Status: "Enabled", Filter: { Prefix: "" }, AbortIncompleteMultipartUpload: { DaysAfterInitiation: 2 } };
  const theirs = { ID: "logs", Status: "Enabled", Filter: { Prefix: "logs/" }, Expiration: { Days: 30 } };
  /** A bucket with these rules, which a put replaces, as S3 does. */
  function bucket(rules?: unknown[]) {
    let current = rules;
    return answer((name) => {
      if (name === "PutBucketLifecycleConfigurationCommand") {
        current = (sentRules().at(-1) as unknown[]) ?? current;
        return {};
      }
      if (!current) throw Object.assign(new Error("none"), { name: "NoSuchLifecycleConfiguration" });
      return { Rules: current };
    });
  }
  let sent: ReturnType<typeof answer>;
  const sentRules = () =>
    sent.filter(({ name }) => name === "PutBucketLifecycleConfigurationCommand").map(({ input }) => (input.LifecycleConfiguration as { Rules: unknown[] }).Rules);

  it.each([
    ["without any rule", undefined, [OURS]],
    ["with rules of its own, which stay", [theirs], [theirs, OURS]],
    ["with an older one of ours", [{ ...OURS, AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 } }, theirs], [theirs, OURS]],
  ])("is set once on a bucket %s", async (_name, before, after) => {
    sent = bucket(before);
    const client = createStorageClient(config);
    expect(await client.ensureAbortIncompleteMultipart()).toBe(true);
    expect(sentRules()).toEqual([after]);
    expect(await client.ensureAbortIncompleteMultipart()).toBe(false);
    expect(sentRules()).toHaveLength(1);
  });

  it("writes nothing when the rules cannot be read, for a put would drop them", async () => {
    sent = answer(() => {
      throw Object.assign(new Error("no"), { name: "AccessDenied" });
    });
    await expect(createStorageClient(config).ensureAbortIncompleteMultipart()).rejects.toThrow("no");
    expect(sentRules()).toEqual([]);
  });
});
