/**
 * The preview of a project file (FOLDERS-V2-AND-HIERARCHY-PLAN §7.4): a poster
 * and one 720p MP4 of a video, one image of a picture. ffprobe says which it is,
 * not the file's name.
 */
import { execFile } from "node:child_process";
import { constants, setPriority } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { MAX_PROXY_FPS, MediaRejectedError } from "./media-policy.js";
import {
  ffmpegThreads,
  ffmpegTimeoutMs,
  gopFrames,
  INPUT_GUARD,
  probeMedia,
  videoMetadataOf,
  VIDEO_ONLY,
  type VideoMetadata,
} from "./transcode.js";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 10 * 1024 * 1024;

export const POSTER_SIZE = 640;
const PROXY_HEIGHT = 720;
/** Twice what the proxy may take (`-maxrate`): a clip above it is encoded, for a copy would stall on an ordinary line. */
const MAX_COPIED_BIT_RATE = 6_000_000;
/** A picture beyond this is a decompression bomb rather than a photograph. */
const MAX_PICTURE_PIXELS = 200_000_000;
/** What ffprobe calls a picture that has no file extension to go by. */
const PICTURE_DEMUXERS: ReadonlySet<string> = new Set(["jpeg_pipe", "png_pipe", "webp_pipe"]);

export interface Preview {
  /** File names in the output folder. */
  readonly poster: string;
  readonly proxy: string | null;
  /** Of the original. */
  readonly width: number;
  readonly height: number;
  readonly durationMs: number | null;
}
export type RenderPreview = (inputPath: string, outDir: string) => Promise<Preview>;

/** Previews give way to everything else that wants the processor. */
async function ffmpeg(args: string[], timeout: number) {
  const running = execFileAsync("ffmpeg", ["-y", ...INPUT_GUARD, ...args], { timeout, maxBuffer: MAX_BUFFER });
  try {
    if (running.child?.pid) setPriority(running.child.pid, constants.priority.PRIORITY_LOW);
  } catch {
    // Already finished, or not allowed here: it runs at the normal priority.
  }
  await running;
}

/**
 * What every browser plays already: H.264, 8-bit 4:2:0, at most 720 lines and 60 fps, in an MP4 or a
 * MOV. Its pictures are copied, which takes seconds where an encode takes as long as the clip.
 */
const isPlayable = (video: VideoMetadata) =>
  video.demuxer === "mov" &&
  video.videoCodec === "h264" &&
  (video.pixFmt === "yuv420p" || video.pixFmt === "yuvj420p") &&
  video.height <= PROXY_HEIGHT &&
  video.fpsNum / video.fpsDen <= MAX_PROXY_FPS &&
  video.bitRate !== null &&
  video.bitRate <= MAX_COPIED_BIT_RATE;

const AAC = ["-c:a", "aac", "-b:a", "128k", "-ac", "2"];

/** How the proxy's streams are made. */
function proxyCodecs(video: VideoMetadata): string[] {
  if (isPlayable(video)) return ["-c", "copy", ...(video.audioCodec === "aac" || !video.hasAudio ? [] : AAC)];
  const gop = String(gopFrames({ num: video.proxyFpsNum, den: video.proxyFpsDen }));
  return [
    "-vf", `scale=-2:'min(${PROXY_HEIGHT},trunc(ih/2)*2)'`,
    "-fps_mode", "cfr",
    "-r", `${video.proxyFpsNum}/${video.proxyFpsDen}`,
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-profile:v", "main",
    // Camera originals are often 10-bit 4:2:2, which browsers do not play.
    "-pix_fmt", "yuv420p",
    "-threads", String(ffmpegThreads()),
    "-crf", "23",
    "-maxrate", "2996k",
    "-bufsize", "4200k",
    // A seek decodes from the keyframe before it.
    "-g", gop,
    "-keyint_min", gop,
    ...(video.hasAudio ? AAC : []),
  ];
}

/** Within `POSTER_SIZE` both ways, never enlarged. */
const FIT = `scale='min(${POSTER_SIZE},iw)':'min(${POSTER_SIZE},ih)':force_original_aspect_ratio=decrease`;
const still = (outDir: string) => ["-vf", FIT, "-frames:v", "1", "-q:v", "3", path.join(outDir, "poster.jpg")];

/** Rejects with `MediaRejectedError` what is neither a video nor a picture we can read. */
export const renderPreview: RenderPreview = async (inputPath, outDir) => {
  const probed = await probeMedia(inputPath);
  const demuxer = probed.format?.format_name ?? "";
  if (PICTURE_DEMUXERS.has(demuxer)) {
    const { width = 0, height = 0 } = probed.streams?.find((stream) => stream.codec_type === "video") ?? {};
    if (width < 1 || height < 1 || width * height > MAX_PICTURE_PIXELS) throw new MediaRejectedError("The picture is too large.");
    await ffmpeg(["-f", demuxer, "-i", inputPath, ...VIDEO_ONLY, ...still(outDir)], ffmpegTimeoutMs(0));
    return { poster: "poster.jpg", proxy: null, width, height, durationMs: null };
  }

  const video = videoMetadataOf(probed);
  const timeout = ffmpegTimeoutMs(video.durationMs);
  const input = ["-threads", String(ffmpegThreads()), "-f", video.demuxer, "-i", inputPath];
  await ffmpeg(["-ss", video.durationMs >= 2000 ? "1" : "0", ...input, ...VIDEO_ONLY, ...still(outDir)], timeout);
  await ffmpeg(
    [
      ...input,
      "-map", "0:v:0",
      ...(video.hasAudio ? ["-map", "0:a:0"] : []),
      ...proxyCodecs(video),
      ...(video.hasAudio ? [] : ["-an"]),
      "-sn", "-dn",
      // The index first, so that it plays before it is all there.
      "-movflags", "+faststart",
      "-f", "mp4",
      path.join(outDir, "proxy.mp4"),
    ],
    timeout,
  );
  return { poster: "poster.jpg", proxy: "proxy.mp4", width: video.width, height: video.height, durationMs: video.durationMs };
};
