import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { probeVideoMetadata, transcodeToHlsAndAssets } from "./transcode.js";

const execFileAsync = promisify(execFile);

describe("worker FFmpeg HLS transcoding pipeline", () => {
  it("probes a real MP4 and generates adaptive HLS playlists, segments and a poster", async () => {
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
      expect(keys).toContain("poster.webp");
      expect(outputs.files.find((f) => f.relativeKey === "poster.webp")?.contentType).toBe("image/webp");
      expect(await firstVideoStream(outputs.posterPath)).toMatchObject({ codec_name: "webp", width: 640, height: 360 });
      expect(keys.some((k) => k.endsWith(".ts"))).toBe(true);

      const masterText = await readFile(outputs.masterPlaylistPath, "utf-8");
      expect(masterText).toContain("720p.m3u8");
      expect(masterText).toContain("480p.m3u8");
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
  ])("encodes a %s source as an 8-bit 4:2:0 proxy with a poster", async (_name, profile, pixFmt, size, proxySize) => {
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

  // The source has its frame number burned in as ten bars, one a bit; the proxy is read back and every
  // frame is compared with the one the player would name for it (§9.2: |error| <= 1).
  it.each(["24000/1001", "25/1", "30000/1001", "30/1", "60/1"])("shows the right frame at %s fps, in 2 s segments that start on a keyframe", async (rate) => {
    const [num, den] = rate.split("/").map(Number) as [number, number];
    const workDir = await mkdtemp(path.join(os.tmpdir(), "codec-ffmpeg-frames-"));
    const inputPath = path.join(workDir, "burned.mp4");
    const outDir = path.join(workDir, "out");
    try {
      await execFileAsync("ffmpeg", [
        "-y", "-f", "lavfi", "-i", `color=c=black:s=320x180:r=${rate}:d=5`,
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=5",
        "-vf", "format=yuv420p,geq=lum='if(bitand(floor(N/pow(2,floor(X*10/W))),1),235,16)':cb=128:cr=128",
        "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", inputPath,
      ]);
      const outputs = await transcodeToHlsAndAssets(inputPath, outDir, await probeVideoMetadata(inputPath));
      const playlist = path.join(outDir, "480p.m3u8");

      const { stdout: probed } = await execFileAsync("ffprobe", [
        "-v", "quiet", "-print_format", "json", "-show_entries", "packet=codec_type,pts_time,flags", playlist,
      ]);
      const packets = (JSON.parse(probed) as { packets: Array<{ codec_type: string; pts_time: string; flags: string }> }).packets;
      const zero = Math.min(...packets.map((packet) => Number(packet.pts_time)));
      const video = packets.filter((packet) => packet.codec_type === "video").sort((a, b) => Number(a.pts_time) - Number(b.pts_time));

      const { stdout: raw } = (await execFileAsync(
        "ffmpeg",
        ["-v", "error", "-i", playlist, "-map", "0:v:0", "-vf", "scale=10:1:flags=area,format=gray", "-fps_mode", "passthrough", "-f", "rawvideo", "-"],
        { encoding: "buffer", maxBuffer: 1 << 24 },
      )) as unknown as { stdout: Buffer };
      expect(raw.length / 10).toBe(video.length);
      expect(video.length).toBeGreaterThan((4.5 * num) / den);
      const worst = Math.max(
        ...video.map((packet, i) => {
          const burned = [...raw.subarray(i * 10, i * 10 + 10)].reduce((n, luma, bit) => n + (luma > 125 ? 2 ** bit : 0), 0);
          return Math.abs(Math.round(((Number(packet.pts_time) - zero) * num) / den) - burned);
        }),
      );
      expect(worst).toBeLessThanOrEqual(1);

      const lengths = [...(await readFile(playlist, "utf-8")).matchAll(/#EXTINF:([\d.]+)/g)].map((match) => Number(match[1]));
      expect(lengths).toHaveLength(3);
      for (const length of lengths.slice(0, -1)) expect(length).toBeCloseTo(2, 1);
      const gop = Math.ceil((2 * num) / den);
      expect(video.flatMap((packet, i) => (packet.flags.startsWith("K") ? [i] : []))).toEqual([0, gop, 2 * gop]);
      expect(await readFile(playlist, "utf-8")).toContain("#EXT-X-INDEPENDENT-SEGMENTS");

      // The master playlist describes the stream as ffprobe sees it.
      const { profile, level } = (await firstVideoStream(playlist)) as { profile: string; level: number };
      expect(profile).toBe("Main");
      expect(await readFile(outputs.masterPlaylistPath, "utf-8")).toMatch(
        new RegExp(`CODECS="avc1\\.4d[0-9a-f]{2}${level.toString(16).padStart(2, "0")},mp4a\\.40\\.2",FRAME-RATE=${(num / den).toFixed(3)}`),
      );
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 60_000);
});
