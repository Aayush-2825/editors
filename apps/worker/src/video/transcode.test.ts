import { execFile } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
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
});
