/** What keeps the worker process up, and what lets it go down in time (§9.3). */
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishWithin, reportWorkerErrors, STALE_WORK_MS, sweepTranscodeTmp } from "./lifecycle.js";

afterEach(() => void vi.restoreAllMocks());

describe("an error of a BullMQ worker", () => {
  it("is logged and does not end the process", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const worker = Object.assign(new EventEmitter(), { name: "media-purge" });
    // Without a listener Node throws what is emitted as `error`.
    expect(() => worker.emit("error", new Error("read ECONNRESET"))).toThrow("ECONNRESET");
    reportWorkerErrors([worker]);
    expect(() => worker.emit("error", new Error("read ECONNRESET"))).not.toThrow();
    expect(log.mock.calls.flat().join(" ")).toMatch(/media-purge.*ECONNRESET/);
  });

  it("is heard for every worker that is started", async () => {
    const source = await readFile(new URL("./index.ts", import.meta.url), "utf8");
    const started = [...source.matchAll(/^const (\w+) = create\w*Workers?\(/gm)].map(([, name]) => name!);
    expect(started).toHaveLength(10);
    const list = /^const workers = \[([^\]]*)\]/m.exec(source)?.[1] ?? "";
    // `consumerWorkers` is three.
    expect(list.split(",").map((name) => name.trim().replace("...", "")).filter(Boolean).sort()).toEqual(started.sort());
    expect(source).toContain("reportWorkerErrors(workers)");
  });
});

describe("finishWithin", () => {
  it("waits for everything, though some of it fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let isDone = false;
    const slow = new Promise<void>((resolve) => setTimeout(() => ((isDone = true), resolve()), 30));
    expect(await finishWithin(5_000, [Promise.reject(new Error("closed already")), slow])).toBe(true);
    expect(isDone).toBe(true);
    expect(log.mock.calls.flat().join(" ")).toContain("closed already");
  });

  it("does not wait for ever", async () => {
    const start = Date.now();
    expect(await finishWithin(50, [new Promise(() => undefined)])).toBe(false);
    expect(Date.now() - start).toBeLessThan(2_000);
  });
});

describe("sweepTranscodeTmp", () => {
  let root: string;
  beforeEach(async () => void (root = await mkdtemp(path.join(tmpdir(), "sweep-"))));
  afterEach(() => rm(root, { recursive: true, force: true }));
  const old = new Date(Date.now() - STALE_WORK_MS - 60_000);

  /** A job's folder as a crash leaves it: the original, and an `out` folder with a segment. */
  async function work(name: string, segmentAt: Date) {
    const out = path.join(root, name, "out");
    await mkdir(out, { recursive: true });
    await writeFile(path.join(root, name, "input"), "x");
    await writeFile(path.join(out, "480p_0000.ts"), "x");
    await utimes(path.join(root, name, "input"), old, old);
    await utimes(path.join(out, "480p_0000.ts"), segmentAt, segmentAt);
    for (const dir of [out, path.join(root, name)]) await utimes(dir, old, old);
  }

  it("removes what a crash left, not what another worker writes to, nor what is not ours", async () => {
    const [stale, live] = [`${randomUUID()}-12`, `${randomUUID()}-13`];
    await work(stale, old);
    await work(live, new Date());
    await work("lost+found", old);
    await writeFile(path.join(root, "notes.txt"), "x");
    await utimes(path.join(root, "notes.txt"), old, old);
    expect(await sweepTranscodeTmp(root)).toBe(1);
    expect((await readdir(root)).sort()).toEqual([live, "lost+found", "notes.txt"].sort());
  });

  it("does nothing without a folder", async () => {
    expect(await sweepTranscodeTmp(path.join(root, "none"))).toBe(0);
  });
});
