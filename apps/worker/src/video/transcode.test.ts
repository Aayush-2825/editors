import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { probeVideoMetadata, transcodeToHlsAndAssets } from "./transcode.js";

const execFileAsync = promisify(execFile);

describe("worker FFmpeg HLS transcoding pipeline", () => {
  it("probes a real MP4 and generates adaptive HLS playlists, segments, poster, and VTT sprites", async () => {
    const workDir = path.join(os.tmpdir(), `codec-ffmpeg-test-${Date.now()}`);
    const inputPath = path.join(workDir, "sample.mp4");
    const outDir = path.join(workDir, "out");
    await mkdir(workDir, { recursive: true });

    try {
      await execFileAsync("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=2:size=1280x720:rate=24",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        inputPath,
      ]);

      const meta = await probeVideoMetadata(inputPath);
      expect(meta.width).toBe(1280);
      expect(meta.height).toBe(720);
      expect(meta.fps).toBe(24);
      expect(meta.durationMs).toBeGreaterThanOrEqual(1800);
      expect(meta.hasAudio).toBe(true);

      const outputs = await transcodeToHlsAndAssets(inputPath, outDir, meta);
      const keys = outputs.files.map((f) => f.relativeKey);
      expect(keys).toContain("master.m3u8");
      expect(keys).toContain("720p.m3u8");
      expect(keys).toContain("480p.m3u8");
      expect(keys).toContain("poster.jpg");
      expect(keys).toContain("sprite.jpg");
      expect(keys).toContain("sprites.vtt");
      expect(keys.some((k) => k.endsWith(".ts"))).toBe(true);

      const masterText = await readFile(outputs.masterPlaylistPath, "utf-8");
      expect(masterText).toContain("720p.m3u8");
      expect(masterText).toContain("480p.m3u8");

      const vttText = await readFile(outputs.vttPath, "utf-8");
      expect(vttText).toContain("WEBVTT");
      expect(vttText).toContain("sprite.jpg#xywh=");
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 30_000);

  it("clamps a 120 fps source to a 60 fps proxy and stores the source timing", async () => {
    const workDir = path.join(os.tmpdir(), `codec-ffmpeg-hfr-${Date.now()}`);
    const inputPath = path.join(workDir, "hfr.mp4");
    const outDir = path.join(workDir, "out");
    await mkdir(workDir, { recursive: true });
    try {
      await execFileAsync("ffmpeg", [
        "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=640x360:rate=120",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", inputPath,
      ]);
      const meta = await probeVideoMetadata(inputPath);
      expect(meta).toMatchObject({ fpsNum: 120, fpsDen: 1, proxyFpsNum: 60, proxyFpsDen: 1, vfr: false, fps: 60 });
      await transcodeToHlsAndAssets(inputPath, outDir, meta);
      const { stdout } = await execFileAsync("ffprobe", [
        "-v", "quiet", "-print_format", "json", "-show_streams", path.join(outDir, "480p.m3u8"),
      ]);
      const stream = (JSON.parse(stdout) as { streams: Array<{ codec_type: string; r_frame_rate: string }> }).streams.find(
        (st) => st.codec_type === "video",
      );
      expect(stream?.r_frame_rate).toBe("60/1");
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 60_000);

  it("rejects a container that is not on the allowlist before encoding", async () => {
    const workDir = path.join(os.tmpdir(), `codec-ffmpeg-flv-${Date.now()}`);
    const inputPath = path.join(workDir, "clip.flv");
    await mkdir(workDir, { recursive: true });
    try {
      await execFileAsync("ffmpeg", [
        "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=320x180:rate=24",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", inputPath,
      ]);
      await expect(probeVideoMetadata(inputPath)).rejects.toThrow('Unsupported container "flv"');
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 30_000);

  it.each([
    ["avi", "avi", "mpeg4"],
    ["mts", "mpegts", "libx264"],
  ])("accepts %s sources (container allowlist keeps avi, mts and m2ts)", async (ext, format, codec) => {
    const workDir = path.join(os.tmpdir(), `codec-ffmpeg-${ext}-${Date.now()}`);
    const inputPath = path.join(workDir, `clip.${ext}`);
    await mkdir(workDir, { recursive: true });
    try {
      await execFileAsync("ffmpeg", [
        "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=320x180:rate=25",
        "-c:v", codec, "-pix_fmt", "yuv420p", "-f", format, inputPath,
      ]);
      // avi with mpeg4 is rejected by the codec allowlist; the container itself is allowed.
      if (ext === "avi") {
        await expect(probeVideoMetadata(inputPath)).rejects.toThrow('Unsupported video codec "mpeg4"');
      } else {
        expect(await probeVideoMetadata(inputPath)).toMatchObject({ demuxer: "mpegts", fps: 25 });
      }
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 30_000);

  // Editing masters are 4:2:2 or 4:4:4 at 10 bits, which the Main profile cannot encode (and no browser
  // plays): the proxy has to be converted to 8-bit 4:2:0. 4:2:0 also needs even dimensions.
  it.each([
    ["ProRes 4:2:2 10-bit", "standard", "yuv422p10le", "640x360", "640x360"],
    ["ProRes 4:4:4 10-bit", "4444", "yuv444p10le", "640x360", "640x360"],
    ["ProRes 4:4:4 with an odd height", "4444", "yuv444p10le", "640x361", "638x360"],
  ])("encodes a %s source as an 8-bit 4:2:0 proxy with poster and sprite", async (_name, profile, pixFmt, size, proxySize) => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), "codec-ffmpeg-prores-"));
    const inputPath = path.join(workDir, "master.mov");
    const outDir = path.join(workDir, "out");
    try {
      await execFileAsync("ffmpeg", [
        "-y", "-f", "lavfi", "-i", `testsrc=duration=2:size=${size}:rate=24`,
        "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
        "-vf", `format=${pixFmt}`, "-c:v", "prores_ks", "-profile:v", profile, "-pix_fmt", pixFmt,
        "-c:a", "pcm_s16le", "-shortest", inputPath,
      ]);
      expect(await firstVideoStream(inputPath)).toMatchObject({ codec_name: "prores", pix_fmt: expect.stringContaining(pixFmt.slice(0, 7)) });

      const meta = await probeVideoMetadata(inputPath);
      const outputs = await transcodeToHlsAndAssets(inputPath, outDir, meta);

      const [width, height] = proxySize.split("x").map(Number);
      expect(await firstVideoStream(path.join(outDir, "480p.m3u8"))).toMatchObject({ profile: "Main", pix_fmt: "yuv420p", width, height });
      expect(await readFile(outputs.masterPlaylistPath, "utf-8")).toContain(`RESOLUTION=${proxySize}`);
      expect((await stat(outputs.posterPath)).size).toBeGreaterThan(0);
      expect((await stat(path.join(outDir, "sprite.jpg"))).size).toBeGreaterThan(0);
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 60_000);

  async function firstVideoStream(file: string) {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "quiet", "-print_format", "json", "-show_streams", "-select_streams", "v:0", file,
    ]);
    return (JSON.parse(stdout) as { streams: Array<Record<string, unknown>> }).streams[0];
  }

  async function proxyRate(outDir: string) {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "quiet", "-print_format", "json", "-show_streams", path.join(outDir, "480p.m3u8"),
    ]);
    return (JSON.parse(stdout) as { streams: Array<{ codec_type: string; r_frame_rate: string }> }).streams.find(
      (st) => st.codec_type === "video",
    )?.r_frame_rate;
  }

  it("keeps 24000/1001 (23.976) exactly: stored timing, proxy rate and frame count", async () => {
    const workDir = path.join(os.tmpdir(), `codec-ffmpeg-ntsc-${Date.now()}`);
    const inputPath = path.join(workDir, "ntsc.mp4");
    const outDir = path.join(workDir, "out");
    await mkdir(workDir, { recursive: true });
    try {
      await execFileAsync("ffmpeg", [
        "-y", "-f", "lavfi", "-i", "testsrc=duration=2:size=640x360:rate=24000/1001",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", inputPath,
      ]);
      const meta = await probeVideoMetadata(inputPath);
      expect(meta).toMatchObject({ fpsNum: 24000, fpsDen: 1001, proxyFpsNum: 24000, proxyFpsDen: 1001, vfr: false, fps: 24 });
      await transcodeToHlsAndAssets(inputPath, outDir, meta);
      expect(await proxyRate(outDir)).toBe("24000/1001");
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 60_000);

  it("detects a real variable-frame-rate file, snaps it to a standard rate and encodes a constant-rate proxy", async () => {
    const workDir = path.join(os.tmpdir(), `codec-ffmpeg-vfr-${Date.now()}`);
    const inputPath = path.join(workDir, "vfr.mp4");
    const outDir = path.join(workDir, "out");
    await mkdir(workDir, { recursive: true });
    try {
      // Frames 0-4 of every 7 are kept at their original timestamps: bursts at 30 fps, gaps between them,
      // about 21.4 fps on average.
      await execFileAsync("ffmpeg", [
        "-y", "-f", "lavfi", "-i", "testsrc=duration=4:size=640x360:rate=30",
        "-vf", "select=lt(mod(n\\,7)\\,5)", "-fps_mode", "passthrough",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", inputPath,
      ]);
      const { stdout } = await execFileAsync("ffprobe", [
        "-v", "quiet", "-print_format", "json", "-show_streams", inputPath,
      ]);
      const raw = (JSON.parse(stdout) as { streams: Array<{ r_frame_rate: string; avg_frame_rate: string }> }).streams[0]!;
      const [rn, rd] = raw.r_frame_rate.split("/").map(Number);
      const [an, ad] = raw.avg_frame_rate.split("/").map(Number);
      // The fixture really is VFR to ffprobe (the two rates differ by more than 1%).
      expect(Math.abs(rn! / rd! - an! / ad!) / (an! / ad!)).toBeGreaterThan(0.01);

      const meta = await probeVideoMetadata(inputPath);
      // 21.4 fps snaps to the nearest standard rate, 23.976.
      expect(meta).toMatchObject({ vfr: true, fpsNum: 24000, fpsDen: 1001, proxyFpsNum: 24000, proxyFpsDen: 1001 });
      await transcodeToHlsAndAssets(inputPath, outDir, meta);
      expect(await proxyRate(outDir)).toBe("24000/1001");
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 60_000);
});
