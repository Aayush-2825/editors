import { execFile } from "node:child_process";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { assertAllowedMedia, decideFrameRate } from "./media-policy.js";

const execFileAsync = promisify(execFile);

/** Inputs are local files only: a crafted playlist or concat input cannot make FFmpeg fetch a URL (§9.3). */
export const INPUT_GUARD = ["-protocol_whitelist", "file,pipe"] as const;

/** ffprobe only reads headers; a file that needs longer is not one we want. */
export const FFPROBE_TIMEOUT_MS = 30_000;
const MIN_FFMPEG_TIMEOUT_MS = 120_000;
const MAX_FFMPEG_TIMEOUT_MS = 2 * 60 * 60 * 1000;

/** §9.3: 4x the media duration, at least 2 minutes, at most 2 hours. */
export function ffmpegTimeoutMs(durationMs: number): number {
  return Math.min(MAX_FFMPEG_TIMEOUT_MS, Math.max(MIN_FFMPEG_TIMEOUT_MS, Math.round(durationMs) * 4));
}

/** JPEG cannot be taller or wider than this. */
export const MAX_SPRITE_PIXELS = 65_535;
const THUMB_WIDTH = 160;
const THUMB_HEIGHT = 90;
const SPRITE_COLUMNS = 5;
const BASE_SPRITE_INTERVAL_SEC = 2;

/** The sprite sheet grid. A long video gets a longer interval so the sheet stays within JPEG's limit. */
export function spriteLayout(durationMs: number) {
  const totalSec = Math.max(1, Math.ceil(durationMs / 1000));
  const maxRows = Math.floor(MAX_SPRITE_PIXELS / THUMB_HEIGHT) - 1;
  const maxThumbs = maxRows * SPRITE_COLUMNS;
  const intervalSec = Math.max(BASE_SPRITE_INTERVAL_SEC, Math.ceil(totalSec / maxThumbs));
  const thumbCount = Math.max(1, Math.ceil(totalSec / intervalSec));
  const cols = Math.min(SPRITE_COLUMNS, thumbCount);
  const rows = Math.max(1, Math.ceil(thumbCount / cols));
  return { totalSec, intervalSec, thumbCount, cols, rows };
}

/** One video stream only: audio, subtitles and data are never decoded for a still or a sprite. */
export const VIDEO_ONLY = ["-map", "0:v:0", "-an", "-sn", "-dn"] as const;

export interface VideoMetadata {
  durationMs: number;
  /** Rounded proxy rate, for encoder settings only. */
  fps: number;
  /** Source timing, stored as probed (a VFR source is snapped to a standard rate). */
  fpsNum: number;
  fpsDen: number;
  /** The constant rate the proxy is encoded at: the source rate, never above 60 fps. */
  proxyFpsNum: number;
  proxyFpsDen: number;
  vfr: boolean;
  /** FFmpeg demuxer chosen from the probed container; forced with `-f` on every input. */
  demuxer: string;
  width: number;
  height: number;
  hasAudio: boolean;
}

export interface TranscodeOutputs {
  masterPlaylistPath: string;
  posterPath: string;
  vttPath: string;
  files: Array<{ localPath: string; relativeKey: string; contentType: string }>;
}

export async function probeVideoMetadata(
  inputPath: string,
): Promise<VideoMetadata> {
  const { stdout } = await execFileAsync("ffprobe", [
    ...INPUT_GUARD,
    "-v",
    "quiet",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    inputPath,
  ], { timeout: FFPROBE_TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024 });

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
    }>;
  };

  const videoStream = parsed.streams?.find((s) => s.codec_type === "video");
  const audioStream = parsed.streams?.find((s) => s.codec_type === "audio");
  const durationSec = Number(parsed.format?.duration ?? 0);
  const demuxer = assertAllowedMedia({
    formatName: parsed.format?.format_name,
    videoCodec: videoStream?.codec_name,
    audioCodec: audioStream?.codec_name,
  });
  const rate = decideFrameRate({
    rFrameRate: videoStream?.r_frame_rate,
    avgFrameRate: videoStream?.avg_frame_rate,
  });

  return {
    durationMs: Number.isFinite(durationSec)
      ? Math.max(0, Math.round(durationSec * 1000))
      : 0,
    fps: Math.max(1, Math.round(rate.proxy.num / rate.proxy.den)),
    fpsNum: rate.source.num,
    fpsDen: rate.source.den,
    proxyFpsNum: rate.proxy.num,
    proxyFpsDen: rate.proxy.den,
    vfr: rate.vfr,
    demuxer,
    width: videoStream?.width ?? 1920,
    height: videoStream?.height ?? 1080,
    hasAudio: Boolean(audioStream),
  };
}

interface LadderProfile {
  name: string;
  height: number;
  videoBitrate: string;
  maxrate: string;
  bufsize: string;
  bandwidth: number;
}

const LADDER: readonly LadderProfile[] = [
  {
    name: "1080p",
    height: 1080,
    videoBitrate: "5000k",
    maxrate: "5350k",
    bufsize: "7500k",
    bandwidth: 5_200_000,
  },
  {
    name: "720p",
    height: 720,
    videoBitrate: "2800k",
    maxrate: "2996k",
    bufsize: "4200k",
    bandwidth: 2_950_000,
  },
  {
    name: "480p",
    height: 480,
    videoBitrate: "1400k",
    maxrate: "1498k",
    bufsize: "2100k",
    bandwidth: 1_500_000,
  },
];

function formatVttTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.floor((s - Math.floor(s)) * 1000);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}.${pad(ms, 3)}`;
}

function contentTypeForFile(fileName: string): string {
  if (fileName.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (fileName.endsWith(".ts")) return "video/mp2t";
  if (fileName.endsWith(".vtt")) return "text/vtt";
  if (fileName.endsWith(".jpg") || fileName.endsWith(".jpeg")) return "image/jpeg";
  return "application/octet-stream";
}

export async function transcodeToHlsAndAssets(
  inputPath: string,
  outDir: string,
  metadata: VideoMetadata,
): Promise<TranscodeOutputs> {
  await mkdir(outDir, { recursive: true });

  const timeout = ffmpegTimeoutMs(metadata.durationMs);
  const profiles = LADDER.filter((p) => p.height <= metadata.height);
  const activeProfiles =
    profiles.length > 0 ? profiles : [LADDER[LADDER.length - 1]!];
  const gopSize = Math.max(24, metadata.fps * 4);

  const masterLines: string[] = ["#EXTM3U", "#EXT-X-VERSION:3"];

  for (const profile of activeProfiles) {
    const playlistName = `${profile.name}.m3u8`;
    const segmentPattern = path.join(outDir, `${profile.name}_%04d.ts`);
    const playlistPath = path.join(outDir, playlistName);

    const args = [
      "-y",
      ...INPUT_GUARD,
      "-f",
      metadata.demuxer,
      "-i",
      inputPath,
      "-map",
      "0:v:0",
      ...(metadata.hasAudio ? ["-map", "0:a:0"] : []),
      "-vf",
      `scale=-2:'min(${profile.height},trunc(ih/2)*2)'`,
      "-fps_mode",
      "cfr",
      "-r",
      `${metadata.proxyFpsNum}/${metadata.proxyFpsDen}`,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-profile:v",
      "main",
      // Main profile is 8-bit 4:2:0 only; ProRes and DNxHR sources are 10-bit 4:2:2 or 4:4:4.
      "-pix_fmt",
      "yuv420p",
      "-crf",
      "21",
      "-b:v",
      profile.videoBitrate,
      "-maxrate",
      profile.maxrate,
      "-bufsize",
      profile.bufsize,
      "-g",
      String(gopSize),
      "-keyint_min",
      String(gopSize),
      "-sc_threshold",
      "0",
      ...(metadata.hasAudio
        ? ["-c:a", "aac", "-b:a", "128k", "-ac", "2"]
        : ["-an"]),
      "-sn",
      "-dn",
      "-f",
      "hls",
      "-hls_time",
      "4",
      "-hls_playlist_type",
      "vod",
      "-hls_segment_filename",
      segmentPattern,
      playlistPath,
    ];

    await execFileAsync("ffmpeg", args, { maxBuffer: 10 * 1024 * 1024, timeout });

    const scaledHeight = Math.min(profile.height, Math.floor(metadata.height / 2) * 2);
    const scaledWidth = Math.max(
      2,
      Math.round((metadata.width * scaledHeight) / Math.max(1, metadata.height) / 2) * 2,
    );
    masterLines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${profile.bandwidth},RESOLUTION=${scaledWidth}x${scaledHeight}`,
      playlistName,
    );
  }

  const masterPlaylistPath = path.join(outDir, "master.m3u8");
  await writeFile(masterPlaylistPath, `${masterLines.join("\n")}\n`, "utf-8");

  const posterPath = path.join(outDir, "poster.jpg");
  const posterSeek = metadata.durationMs >= 2000 ? "1" : "0";
  await execFileAsync("ffmpeg", [
    "-y",
    ...INPUT_GUARD,
    "-ss",
    posterSeek,
    "-f",
    metadata.demuxer,
    "-i",
    inputPath,
    ...VIDEO_ONLY,
    "-vframes",
    "1",
    "-q:v",
    "3",
    posterPath,
  ], { timeout, maxBuffer: 10 * 1024 * 1024 });

  const spritePath = path.join(outDir, "sprite.jpg");
  const { totalSec, intervalSec, thumbCount, cols, rows } = spriteLayout(metadata.durationMs);

  await execFileAsync("ffmpeg", [
    "-y",
    ...INPUT_GUARD,
    "-f",
    metadata.demuxer,
    "-i",
    inputPath,
    ...VIDEO_ONLY,
    "-vf",
    `fps=1/${intervalSec},scale=${THUMB_WIDTH}:${THUMB_HEIGHT},tile=${cols}x${rows}`,
    "-frames:v",
    "1",
    "-q:v",
    "5",
    spritePath,
  ], { timeout, maxBuffer: 10 * 1024 * 1024 });

  const vttLines: string[] = ["WEBVTT", ""];
  for (let i = 0; i < thumbCount; i++) {
    const start = i * intervalSec;
    const end = Math.min(totalSec, (i + 1) * intervalSec);
    const col = i % cols;
    const row = Math.floor(i / cols);
    vttLines.push(
      `${formatVttTime(start)} --> ${formatVttTime(end)}`,
      `sprite.jpg#xywh=${col * THUMB_WIDTH},${row * THUMB_HEIGHT},${THUMB_WIDTH},${THUMB_HEIGHT}`,
      "",
    );
  }

  const vttPath = path.join(outDir, "sprites.vtt");
  await writeFile(vttPath, vttLines.join("\n"), "utf-8");

  const entries = await readdir(outDir);
  const files = entries.map((name) => ({
    localPath: path.join(outDir, name),
    relativeKey: name,
    contentType: contentTypeForFile(name),
  }));

  return {
    masterPlaylistPath,
    posterPath,
    vttPath,
    files,
  };
}
