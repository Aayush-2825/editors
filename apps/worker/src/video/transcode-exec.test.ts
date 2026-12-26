/**
 * The one FFmpeg run behind a review proxy (§9.1, §9.3): one decode, capped CRF, 2 s segments cut on
 * the exact frame rate, a timeout on every call, and a master playlist measured from what was made.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Call {
  cmd: string;
  args: string[];
  opts: { timeout?: number; cwd?: string };
}
const calls: Call[] = [];
const source = { width: 1920, height: 1080, rate: "24/1", duration: "10", audio: true };
/** Main profile, level 4.0, as x264 writes it: an access unit delimiter, then the SPS. */
const SEGMENT_HEAD = Buffer.from("47400000000109f000000001674d40280000", "hex");

vi.mock("node:child_process", () => ({
  execFile: (cmd: string, args: string[], opts: Call["opts"], cb: (e: Error | null, r?: { stdout: string; stderr: string }) => void) => {
    calls.push({ cmd, args, opts });
    if (cmd === "ffprobe") {
      const streams = [
        { codec_type: "video", codec_name: "h264", width: source.width, height: source.height, r_frame_rate: source.rate, avg_frame_rate: source.rate },
        ...(source.audio ? [{ codec_type: "audio", codec_name: "aac" }] : []),
      ];
      cb(null, { stdout: JSON.stringify({ format: { duration: source.duration, format_name: "mov,mp4,m4a,3gp,3g2,mj2" }, streams }), stderr: "" });
      return;
    }
    // Two segments a rendition: 2 s of 500,000 bytes, then a last half second of 200,000.
    for (const [, name] of args.join(" ").matchAll(/(\d+p)\.m3u8/g)) {
      const at = (file: string) => path.join(opts.cwd ?? path.dirname(args.at(-1)!), file);
      writeFileSync(at(`${name}.m3u8`), `#EXTM3U\n#EXTINF:2.0,\n${name}_0000.ts\n#EXTINF:0.5,\n${name}_0001.ts\n#EXT-X-ENDLIST\n`);
      writeFileSync(at(`${name}_0000.ts`), Buffer.concat([SEGMENT_HEAD], 500_000));
      writeFileSync(at(`${name}_0001.ts`), Buffer.concat([SEGMENT_HEAD], 200_000));
    }
    cb(null, { stdout: "", stderr: "" });
  },
}));

import {
  avcCodecName,
  ffmpegThreads,
  ffmpegTimeoutMs,
  FFPROBE_TIMEOUT_MS,
  gopFrames,
  measureBandwidth,
  probeVideoMetadata,
  transcodeToHlsAndAssets,
} from "./transcode.js";

let out: string;
beforeEach(() => {
  calls.length = 0;
  Object.assign(source, { width: 1920, height: 1080, rate: "24/1", duration: "10", audio: true });
  out = mkdtempSync(path.join(os.tmpdir(), "codec-exec-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(out, { recursive: true, force: true });
});

async function encode(over: Partial<typeof source> = {}) {
  Object.assign(source, over);
  const outputs = await transcodeToHlsAndAssets("in.mp4", out, await probeVideoMetadata("in.mp4"));
  const runs = calls.filter((call) => call.cmd === "ffmpeg");
  return { outputs, runs, args: runs[0]!.args, line: runs[0]!.args.join(" ") };
}
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe("timeouts", () => {
  it("scales with the media (4x duration), with a floor and the 2 h ceiling", () => {
    expect(ffmpegTimeoutMs(10_000)).toBe(120_000);
    expect(ffmpegTimeoutMs(600_000)).toBe(2_400_000);
    expect(ffmpegTimeoutMs(10 * 3_600_000)).toBe(7_200_000);
    expect(ffmpegTimeoutMs(0)).toBe(120_000);
  });

  it("passes a timeout to ffprobe and to ffmpeg, which has the time its renditions had apart", async () => {
    const { runs } = await encode({ duration: "600" });
    expect(FFPROBE_TIMEOUT_MS).toBe(30_000);
    expect(calls.map((call) => call.cmd)).toEqual(["ffprobe", "ffmpeg"]);
    expect(calls[0]!.opts.timeout).toBe(FFPROBE_TIMEOUT_MS);
    expect(runs[0]!.opts.timeout).toBe(3 * 2_400_000);
    calls.length = 0;
    expect((await encode({ duration: "36000" })).runs[0]!.opts.timeout).toBe(7_200_000);
  });
});

describe("the encode", () => {
  it("decodes the source once for every rendition and the poster", async () => {
    const { runs, args, line } = await encode();
    expect(runs).toHaveLength(1);
    expect(args.filter((arg) => arg === "-i")).toHaveLength(1);
    expect(after(args, "-filter_complex")).toContain("[0:v:0]split=4");
    for (const name of ["1080p.m3u8", "720p.m3u8", "480p.m3u8", "poster.webp"]) expect(line).toContain(name);
  });

  it("encodes the audio once, and never copies it", async () => {
    const { args } = await encode();
    expect(args.filter((arg) => arg === "-c:a")).toHaveLength(1);
    expect(after(args, "-c:a")).toBe("aac");
    expect(after(args, "-ar")).toBe("48000");
    calls.length = 0;
    const silent = await encode({ audio: false });
    expect(silent.args).not.toContain("-c:a");
    expect(silent.args).toContain("-an");
  });

  it("is limited by CRF and its cap alone: a target bit rate would switch CRF off", async () => {
    const { args } = await encode();
    expect(args.filter((arg) => arg.startsWith("-b:v"))).toEqual([]);
    expect(after(args, "-crf")).toBe("21");
    expect([0, 1, 2].map((i) => [after(args, `-maxrate:v:${i}`), after(args, `-bufsize:v:${i}`)])).toEqual([
      ["5350k", "7500k"],
      ["2996k", "4200k"],
      ["1498k", "2100k"],
    ]);
  });

  it.each([
    ["24/1", "48"],
    ["24000/1001", "48"],
    ["25/1", "50"],
    ["30000/1001", "60"],
    ["60000/1001", "120"],
    ["10/1", "20"],
    // A GOP of 48 frames would last 1.98 s here and miss every second cut.
    ["121/5", "49"],
  ])("cuts 2 s segments on a keyframe at %s fps", async (rate, gop) => {
    const { args, line } = await encode({ rate });
    expect(after(args, "-g")).toBe(gop);
    expect(after(args, "-keyint_min")).toBe(gop);
    expect(after(args, "-sc_threshold")).toBe("0");
    expect(after(args, "-r:v")).toBe(rate);
    expect(after(args, "-fps_mode:v")).toBe("cfr");
    expect(args).toContain("-start_at_zero");
    expect(line).toContain("hls_time=2:");
    expect(line).toContain("hls_flags=independent_segments");
    const [num, den] = rate.split("/").map(Number) as [number, number];
    expect((gopFrames({ num, den }) * den) / num).toBeGreaterThanOrEqual(2);
  });

  it.each([
    [2160, ["1080p", "720p", "480p"]],
    [900, ["720p", "480p"]],
    [720, ["720p", "480p"]],
    [360, ["480p"]],
  ])("of a %i line source makes nothing taller", async (height, names) => {
    const { outputs, args } = await encode({ height, width: height * 2 });
    expect(outputs.files.map((file) => file.relativeKey).filter((key) => /^\d+p\.m3u8$/.test(key)).sort()).toEqual(names.map((name) => `${name}.m3u8`).sort());
    // A source below the ladder keeps its own height.
    expect(after(args, "-filter_complex")).toContain(`scale=-2:'min(${Number.parseInt(names[0]!, 10)},trunc(ih/2)*2)'`);
  });

  it("makes a poster of at most 640 pixels, and no sprite sheet", async () => {
    const { outputs, args, line } = await encode();
    expect(after(args, "-filter_complex")).toContain("scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease[poster]");
    expect(after(args, "-quality")).toBe("80");
    expect(path.basename(outputs.posterPath)).toBe("poster.webp");
    expect(line).not.toContain("sprite");
    expect(outputs.files.map((file) => file.relativeKey).join()).not.toMatch(/sprite|\.vtt|\.jpg/);
  });

  it("keeps to the container's processors, or to FFMPEG_THREADS", async () => {
    const threads = (args: string[]) => args.flatMap((arg, i) => (/^-(filter_complex_)?threads$/.test(arg) ? [args[i + 1]] : []));
    expect(threads((await encode()).args)).toEqual(["2", "2", "2"]);
    vi.stubEnv("FFMPEG_THREADS", "4");
    calls.length = 0;
    expect(threads((await encode()).args)).toEqual(["4", "4", "4"]);
    for (const bad of ["0", "-1", "2.5", "many", "", "1000"]) expect(ffmpegThreads({ FFMPEG_THREADS: bad })).toBe(2);
  });
});

describe("the master playlist", () => {
  it("says what was measured: peak and average rate, codecs, size and frame rate", async () => {
    const { outputs } = await encode({ rate: "24000/1001" });
    const lines = (await readFile(outputs.masterPlaylistPath, "utf8")).trim().split("\n");
    expect(lines.slice(0, 3)).toEqual(["#EXTM3U", "#EXT-X-VERSION:6", "#EXT-X-INDEPENDENT-SEGMENTS"]);
    // 700,000 bytes over 2.5 s is more than the 500,000 of the first 2 s; the last half second alone is no peak.
    expect(lines[3]).toBe(
      '#EXT-X-STREAM-INF:BANDWIDTH=2240000,AVERAGE-BANDWIDTH=2240000,RESOLUTION=1920x1080,CODECS="avc1.4d4028,mp4a.40.2",FRAME-RATE=23.976',
    );
    expect(lines.filter((line) => !line.startsWith("#"))).toEqual(["1080p.m3u8", "720p.m3u8", "480p.m3u8"]);
  });

  it("names no audio codec for a silent video", async () => {
    const { outputs } = await encode({ audio: false });
    expect(await readFile(outputs.masterPlaylistPath, "utf8")).toContain('CODECS="avc1.4d4028"');
  });

  it("takes the peak from runs of about a target duration", () => {
    expect(measureBandwidth([{ seconds: 2, bytes: 1000 }, { seconds: 2, bytes: 3000 }, { seconds: 2, bytes: 2000 }])).toEqual({ peak: 12_000, average: 8_000 });
    expect(measureBandwidth([{ seconds: 2, bytes: 1000 }, { seconds: 0.04, bytes: 1000 }])).toEqual({ peak: 7_844, average: 7_844 });
    expect(measureBandwidth([{ seconds: 0.5, bytes: 1000 }])).toEqual({ peak: 16_000, average: 16_000 });
    expect(measureBandwidth([])).toEqual({ peak: 0, average: 0 });
  });

  it("reads the codec from the first SPS, and says nothing without one", () => {
    expect(avcCodecName(SEGMENT_HEAD)).toBe("avc1.4d4028");
    expect(avcCodecName(Buffer.from("0000000109f0", "hex"))).toBeNull();
    expect(avcCodecName(Buffer.from("000001674d", "hex"))).toBeNull();
  });
});
