/** A real child process, which a shutdown must not leave running. */
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMedia } from "./media-process.js";

let root: string;
beforeEach(async () => void (root = await mkdtemp(path.join(tmpdir(), "media-process-"))));
afterEach(() => rm(root, { recursive: true, force: true }));
const isAlive = (pid: number) => {
  try {
    return globalThis.process.kill(pid, 0);
  } catch {
    return false;
  }
};

describe("runMedia", () => {
  it("kills what it started as soon as the worker stops", async () => {
    const stop = new AbortController();
    let pid = 0;
    // Ignores a polite SIGTERM, as FFmpeg may while it writes its last segment.
    const running = runMedia(globalThis.process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], {
      timeout: 60_000,
      signal: stop.signal,
      onStart: (child) => void (pid = child),
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(isAlive(pid)).toBe(true);
    stop.abort();
    await expect(running).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(isAlive(pid)).toBe(false);
  });

  it("starts nothing once the worker has stopped", async () => {
    const file = path.join(root, "made");
    await expect(
      runMedia(globalThis.process.execPath, ["-e", `require('fs').writeFileSync(${JSON.stringify(file)},'')`], { timeout: 10_000, signal: AbortSignal.abort() }),
    ).rejects.toThrow();
    await expect(stat(file)).rejects.toThrow();
  });
});
