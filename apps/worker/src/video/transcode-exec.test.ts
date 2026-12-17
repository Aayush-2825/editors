/**
 * Every FFmpeg and ffprobe call has a timeout (§9.3), the poster and sprite map only the first video
 * stream, and the sprite sheet stays within JPEG's 65,535 px limit however long the video is.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<{ cmd: string; args: string[]; opts: { timeout?: number } }> = [];
vi.mock("node:child_process", () => ({
  execFile: (cmd: string, args: string[], opts: { timeout?: number }, cb: (e: Error | null, r?: { stdout: string; stderr: string }) => void) => {
    calls.push({ cmd, args, opts });
    const stdout =
      cmd === "ffprobe"
        ? JSON.stringify({
            format: { duration: "10", format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
            streams: [{ codec_type: "video", codec_name: "h264", width: 1280, height: 720, r_frame_rate: "24/1", avg_frame_rate: "24/1" }],
          })
        : "";
    cb(null, { stdout, stderr: "" });
  },
}));
vi.mock("node:fs/promises", async (orig) => ({
  ...(await orig<typeof import("node:fs/promises")>()),
  mkdir: async () => undefined,
  writeFile: async () => undefined,
  readdir: async () => [],
}));

import {
  ffmpegTimeoutMs,
  FFPROBE_TIMEOUT_MS,
  MAX_SPRITE_PIXELS,
  probeVideoMetadata,
  spriteLayout,
  transcodeToHlsAndAssets,
} from "./transcode.js";

beforeEach(() => {
  calls.length = 0;
});

describe("timeouts", () => {
  it("scales with the media (4x duration), with a floor and the 2 h ceiling", () => {
    expect(ffmpegTimeoutMs(10_000)).toBe(120_000);
    expect(ffmpegTimeoutMs(600_000)).toBe(2_400_000);
    expect(ffmpegTimeoutMs(10 * 3_600_000)).toBe(7_200_000);
    expect(ffmpegTimeoutMs(0)).toBe(120_000);
  });

  it("passes a timeout to ffprobe and to every ffmpeg call", async () => {
    const meta = await probeVideoMetadata("in.mp4");
    await transcodeToHlsAndAssets("in.mp4", "out", meta);
    expect(calls.length).toBeGreaterThanOrEqual(5);
    for (const call of calls) {
      expect(call.opts.timeout, `${call.cmd} ${call.args.join(" ")}`).toBeGreaterThan(0);
    }
    expect(calls[0]!.opts.timeout).toBe(FFPROBE_TIMEOUT_MS);
    expect(FFPROBE_TIMEOUT_MS).toBe(30_000);
  });
});

describe("single-stream poster and sprite", () => {
  it("maps only the first video stream and drops audio, subtitles and data", async () => {
    const meta = await probeVideoMetadata("in.mp4");
    calls.length = 0;
    await transcodeToHlsAndAssets("in.mp4", "out", meta);
    const outputs = calls.filter((c) => /poster\.jpg$|sprite\.jpg$/.test(c.args.at(-1)!));
    expect(outputs.map((c) => c.args.at(-1)!.replace(/^.*[\\/]/, "")).sort()).toEqual(["poster.jpg", "sprite.jpg"]);
    for (const { args } of outputs) {
      const map = args.indexOf("-map");
      expect(args.slice(map, map + 2)).toEqual(["-map", "0:v:0"]);
      for (const flag of ["-an", "-sn", "-dn"]) expect(args).toContain(flag);
    }
    for (const { args } of calls.filter((c) => c.args.includes("hls"))) {
      for (const flag of ["-sn", "-dn"]) expect(args).toContain(flag);
    }
  });
});

describe("spriteLayout", () => {
  it("keeps a 2 s interval for ordinary videos", () => {
    expect(spriteLayout(10_000)).toMatchObject({ intervalSec: 2, thumbCount: 5, cols: 5, rows: 1 });
  });

  it.each([3_600_000, 10 * 3_600_000, 100 * 3_600_000, 1_000 * 3_600_000])(
    "never exceeds the JPEG height limit, and still covers a %i ms video",
    (durationMs) => {
      const layout = spriteLayout(durationMs);
      expect(layout.rows * 90).toBeLessThanOrEqual(MAX_SPRITE_PIXELS);
      expect(layout.cols * 160).toBeLessThanOrEqual(MAX_SPRITE_PIXELS);
      expect(layout.thumbCount * layout.intervalSec).toBeGreaterThanOrEqual(Math.ceil(durationMs / 1000));
    },
  );

  it("scales the interval for a long video", () => {
    expect(spriteLayout(100 * 3_600_000).intervalSec).toBeGreaterThan(2);
  });
});
