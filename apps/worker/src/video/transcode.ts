import { execFile } from "node:child_process";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { assertAllowedMedia, decideFrameRate } from "./media-policy.js";

const execFileAsync = promisify(execFile);

/** Inputs are local files only: a crafted playlist or concat input cannot make FFmpeg fetch a URL (§9.3). */
const INPUT_GUARD = ["-protocol_whitelist", "file,pipe"] as const;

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
  ]);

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
      `scale=-2:'min(${profile.height},ih)'`,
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

    await execFileAsync("ffmpeg", args, { maxBuffer: 10 * 1024 * 1024 });

    const scaledWidth = Math.max(
      2,
      Math.round((metadata.width * Math.min(profile.height, metadata.height)) / Math.max(1, metadata.height) / 2) * 2,
    );
    const scaledHeight = Math.min(profile.height, metadata.height);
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
    "-vframes",
    "1",
    "-q:v",
    "3",
    posterPath,
  ]);

  const spritePath = path.join(outDir, "sprite.jpg");
  const intervalSec = 2;
  const totalSec = Math.max(1, Math.ceil(metadata.durationMs / 1000));
  const thumbCount = Math.max(1, Math.ceil(totalSec / intervalSec));
  const cols = Math.min(5, thumbCount);
  const rows = Math.max(1, Math.ceil(thumbCount / cols));

  await execFileAsync("ffmpeg", [
    "-y",
    ...INPUT_GUARD,
    "-f",
    metadata.demuxer,
    "-i",
    inputPath,
    "-vf",
    `fps=1/${intervalSec},scale=160:90,tile=${cols}x${rows}`,
    "-frames:v",
    "1",
    "-q:v",
    "5",
    spritePath,
  ]);

  const vttLines: string[] = ["WEBVTT", ""];
  for (let i = 0; i < thumbCount; i++) {
    const start = i * intervalSec;
    const end = Math.min(totalSec, (i + 1) * intervalSec);
    const col = i % cols;
    const row = Math.floor(i / cols);
    vttLines.push(
      `${formatVttTime(start)} --> ${formatVttTime(end)}`,
      `sprite.jpg#xywh=${col * 160},${row * 90},160,90`,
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
