import { execFile } from "node:child_process";
import { mkdir, open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { assertAllowedMedia, decideFrameRate, MediaRejectedError, type Rational } from "./media-policy.js";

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

/** Decoder, filter and encoder threads each. The container has 1.5 CPUs and 2 GB, and x264 keeps frames per thread. */
const DEFAULT_FFMPEG_THREADS = 2;

/** `FFMPEG_THREADS`, or a number that fits the container. FFmpeg's own default is one per core of the host. */
export function ffmpegThreads(source: NodeJS.ProcessEnv = process.env): number {
  const wanted = Number(source.FFMPEG_THREADS);
  return Number.isInteger(wanted) && wanted >= 1 && wanted <= 64 ? wanted : DEFAULT_FFMPEG_THREADS;
}

/** Seconds between keyframes, and so the length of a segment (§9.1). */
export const GOP_SECONDS = 2;

/**
 * Frames in one GOP at the exact rate. Rounded up: a GOP a hair under two seconds would miss the
 * cut and make its segment twice as long.
 */
export function gopFrames({ num, den }: Rational): number {
  return Math.max(1, Math.ceil((GOP_SECONDS * num) / den));
}

/** One video stream only: audio, subtitles and data are never decoded for a still. */
export const VIDEO_ONLY = ["-map", "0:v:0", "-an", "-sn", "-dn"] as const;

export interface VideoMetadata {
  durationMs: number;
  /** Rounded proxy rate, for display only: encoder settings come from the exact one. */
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
  videoCodec: string;
  audioCodec: string | null;
  pixFmt: string | null;
  /** Of the whole file, in bits a second; null when ffprobe does not say. */
  bitRate: number | null;
}

export interface TranscodeOutputs {
  masterPlaylistPath: string;
  posterPath: string;
  files: Array<{ localPath: string; relativeKey: string; contentType: string }>;
}

/** The parts of ffprobe's answer that are read. */
export interface ProbedMedia {
  format?: { duration?: string; format_name?: string; bit_rate?: string };
  streams?: Array<{
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    pix_fmt?: string;
    r_frame_rate?: string;
    avg_frame_rate?: string;
  }>;
}

/** Rejects with `MediaRejectedError` what ffprobe cannot read at all. */
export async function probeMedia(inputPath: string): Promise<ProbedMedia> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [...INPUT_GUARD, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", inputPath],
      { timeout: FFPROBE_TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024 },
    );
    return JSON.parse(stdout) as ProbedMedia;
  } catch (err) {
    // An exit code is ffprobe's own answer; a timeout or a missing program is not about the file.
    if (typeof (err as { code?: unknown }).code === "number") throw new MediaRejectedError("Not a video or a picture.");
    throw err;
  }
}

export const probeVideoMetadata = async (inputPath: string): Promise<VideoMetadata> => videoMetadataOf(await probeMedia(inputPath));

/** Throws `MediaRejectedError` for a container, codec or frame rate that is not allowed. */
export function videoMetadataOf(parsed: ProbedMedia): VideoMetadata {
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
    videoCodec: videoStream?.codec_name ?? "",
    audioCodec: audioStream?.codec_name ?? null,
    pixFmt: videoStream?.pix_fmt ?? null,
    bitRate: Number(parsed.format?.bit_rate) || null,
  };
}

interface LadderProfile {
  name: string;
  height: number;
  /** The most the encoder may spend; below it the quality (`CRF`) decides. */
  maxrate: string;
  bufsize: string;
}

const LADDER: readonly LadderProfile[] = [
  { name: "1080p", height: 1080, maxrate: "5350k", bufsize: "7500k" },
  { name: "720p", height: 720, maxrate: "2996k", bufsize: "4200k" },
  { name: "480p", height: 480, maxrate: "1498k", bufsize: "2100k" },
];
const CRF = "21";

export const POSTER_FILE = "poster.webp";
/** Its longest side. A still of a 6K master is not a thumbnail. */
const POSTER_SIZE = 640;

function contentTypeForFile(fileName: string): string {
  if (fileName.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (fileName.endsWith(".ts")) return "video/mp2t";
  if (fileName.endsWith(".webp")) return "image/webp";
  return "application/octet-stream";
}

/** One HLS rendition of the `tee` output: its own video, and the audio they share. */
function hlsSlave(name: string, index: number, hasAudio: boolean): string {
  const options = [
    `select=\\'v:${index}${hasAudio ? ",a" : ""}\\'`,
    "f=hls",
    `hls_time=${GOP_SECONDS}`,
    "hls_playlist_type=vod",
    "hls_flags=independent_segments",
    `hls_segment_filename=${name}_%04d.ts`,
  ];
  return `[${options.join(":")}]${name}.m3u8`;
}

/**
 * Every rendition and the poster from one decode (§9.1), which is most of the work for a camera
 * original. FFmpeg runs in the output folder, so that `tee` is given plain file names.
 *
 * Audio is encoded once and shared. It is never copied, even when it is AAC already: a copy keeps
 * the packets an edit list hides (encoder priming, or up to a second before a trim), and the player
 * counts from the first packet, so every comment would land frames away from its picture.
 */
function encodeArgs(inputPath: string, metadata: VideoMetadata, profiles: readonly LadderProfile[]): string[] {
  const threads = String(ffmpegThreads());
  const gop = String(gopFrames({ num: metadata.proxyFpsNum, den: metadata.proxyFpsDen }));
  // The first frame, then the one a second in, which replaces it: many videos start on black.
  const posterFrames = metadata.durationMs >= 2000 ? "eq(n,0)+gte(t,1)*lt(prev_selected_t,1)" : "eq(n,0)";
  const graph = [
    `[0:v:0]split=${profiles.length + 1}${profiles.map((_, i) => `[s${i}]`).join("")}[still]`,
    ...profiles.map((profile, i) => `[s${i}]scale=-2:'min(${profile.height},trunc(ih/2)*2)'[v${i}]`),
    `[still]select='${posterFrames}',scale='min(${POSTER_SIZE},iw)':'min(${POSTER_SIZE},ih)':force_original_aspect_ratio=decrease[poster]`,
  ].join(";");

  return [
    "-y",
    "-nostats",
    ...INPUT_GUARD,
    "-start_at_zero",
    "-threads",
    threads,
    "-filter_complex_threads",
    threads,
    "-f",
    metadata.demuxer,
    "-i",
    inputPath,
    "-filter_complex",
    graph,

    ...profiles.flatMap((_, i) => ["-map", `[v${i}]`]),
    ...(metadata.hasAudio ? ["-map", "0:a:0", "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000"] : ["-an"]),
    "-fps_mode:v",
    "cfr",
    "-r:v",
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
    "-threads",
    threads,
    "-crf",
    CRF,
    ...profiles.flatMap((profile, i) => [`-maxrate:v:${i}`, profile.maxrate, `-bufsize:v:${i}`, profile.bufsize]),
    "-g",
    gop,
    "-keyint_min",
    gop,
    "-sc_threshold",
    "0",
    "-sn",
    "-dn",
    "-f",
    "tee",
    profiles.map((profile, i) => hlsSlave(profile.name, i, metadata.hasAudio)).join("|"),

    "-map",
    "[poster]",
    "-fps_mode",
    "passthrough",
    "-c:v",
    "libwebp",
    "-quality",
    "80",
    "-f",
    "image2",
    "-update",
    "1",
    POSTER_FILE,
  ];
}

export interface SegmentSize {
  readonly seconds: number;
  readonly bytes: number;
}

/**
 * Peak and average bit rate of a rendition, as RFC 8216 §4.3.4.2 defines them: the peak is that of
 * any run of segments lasting between half and one and a half target durations, so a last segment of
 * a few frames does not count on its own.
 */
export function measureBandwidth(segments: readonly SegmentSize[], targetSeconds = GOP_SECONDS): { peak: number; average: number } {
  const rate = (bytes: number, seconds: number) => Math.ceil((bytes * 8) / seconds);
  const seconds = segments.reduce((sum, segment) => sum + segment.seconds, 0);
  if (seconds <= 0) return { peak: 0, average: 0 };
  const average = rate(segments.reduce((sum, segment) => sum + segment.bytes, 0), seconds);
  let peak = average;
  for (let from = 0; from < segments.length; from++) {
    let run = 0;
    let bytes = 0;
    for (let to = from; to < segments.length; to++) {
      run += segments[to]!.seconds;
      bytes += segments[to]!.bytes;
      if (run > targetSeconds * 1.5) break;
      if (run >= targetSeconds * 0.5) peak = Math.max(peak, rate(bytes, run));
    }
  }
  return { peak, average };
}

/** The `avc1` name of a stream, from the profile, constraint and level bytes of its first SPS. */
export function avcCodecName(stream: Buffer): string | null {
  for (let at = stream.indexOf("000001", 0, "hex"); at >= 0; at = stream.indexOf("000001", at + 3, "hex")) {
    if ((stream[at + 3]! & 0x1f) === 7 && at + 7 <= stream.length) return `avc1.${stream.toString("hex", at + 4, at + 7)}`;
  }
  return null;
}

/** What the master playlist says of a rendition, measured from the files that were made. */
async function streamInfo(outDir: string, name: string, metadata: VideoMetadata, height: number): Promise<string> {
  const lines = (await readFile(path.join(outDir, `${name}.m3u8`), "utf-8")).split(/\r?\n/);
  const segments: Array<SegmentSize & { readonly file: string }> = [];
  let seconds = 0;
  for (const line of lines) {
    if (line.startsWith("#EXTINF:")) seconds = Number.parseFloat(line.slice("#EXTINF:".length));
    else if (line && !line.startsWith("#")) {
      segments.push({ file: line, seconds, bytes: (await stat(path.join(outDir, line))).size });
    }
  }
  if (segments.length === 0) throw new Error(`FFmpeg made no ${name} segments.`);

  const head = Buffer.alloc(64 * 1024);
  const first = await open(path.join(outDir, segments[0]!.file));
  try {
    await first.read(head, 0, head.length, 0);
  } finally {
    await first.close();
  }
  const video = avcCodecName(head);
  const { peak, average } = measureBandwidth(segments);
  const scaledHeight = Math.min(height, Math.floor(metadata.height / 2) * 2);
  const scaledWidth = Math.max(2, Math.round((metadata.width * scaledHeight) / Math.max(1, metadata.height) / 2) * 2);
  return [
    `#EXT-X-STREAM-INF:BANDWIDTH=${peak}`,
    `AVERAGE-BANDWIDTH=${average}`,
    `RESOLUTION=${scaledWidth}x${scaledHeight}`,
    // A list that leaves a codec out is worse than none: players believe it.
    ...(video ? [`CODECS="${[video, ...(metadata.hasAudio ? ["mp4a.40.2"] : [])].join(",")}"`] : []),
    `FRAME-RATE=${(metadata.proxyFpsNum / metadata.proxyFpsDen).toFixed(3)}`,
  ].join(",");
}

export async function transcodeToHlsAndAssets(
  inputPath: string,
  outDir: string,
  metadata: VideoMetadata,
): Promise<TranscodeOutputs> {
  await mkdir(outDir, { recursive: true });

  // Never taller than the source; one smaller than the whole ladder keeps its own height.
  const fitting = LADDER.filter((profile) => profile.height <= metadata.height);
  const profiles = fitting.length > 0 ? fitting : LADDER.slice(-1);

  await execFileAsync("ffmpeg", encodeArgs(path.resolve(inputPath), metadata, profiles), {
    cwd: outDir,
    maxBuffer: 10 * 1024 * 1024,
    // One run does what a run for each rendition did, in the time those had together.
    timeout: Math.min(MAX_FFMPEG_TIMEOUT_MS, ffmpegTimeoutMs(metadata.durationMs) * profiles.length),
  });

  const master = ["#EXTM3U", "#EXT-X-VERSION:6", "#EXT-X-INDEPENDENT-SEGMENTS"];
  for (const { name, height } of profiles) {
    master.push(await streamInfo(outDir, name, metadata, height), `${name}.m3u8`);
  }
  const masterPlaylistPath = path.join(outDir, "master.m3u8");
  await writeFile(masterPlaylistPath, `${master.join("\n")}\n`, "utf-8");

  const files = (await readdir(outDir)).map((name) => ({
    localPath: path.join(outDir, name),
    relativeKey: name,
    contentType: contentTypeForFile(name),
  }));
  return { masterPlaylistPath, posterPath: path.join(outDir, POSTER_FILE), files };
}
