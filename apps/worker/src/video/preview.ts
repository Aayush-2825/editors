/**
 * The preview of a project file (FOLDERS-V2-AND-HIERARCHY-PLAN §7.4): a poster
 * and one 720p MP4 of a video, one image of a picture. ffprobe says which it is,
 * not the file's name.
 */
import { execFile } from "node:child_process";
import { constants, setPriority } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { MediaRejectedError } from "./media-policy.js";
import { FFPROBE_TIMEOUT_MS, ffmpegTimeoutMs, INPUT_GUARD, probeVideoMetadata, VIDEO_ONLY } from "./transcode.js";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 10 * 1024 * 1024;

export const POSTER_SIZE = 640;
const PROXY_HEIGHT = 720;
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

async function probeFormat(inputPath: string) {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [...INPUT_GUARD, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", "-select_streams", "v:0", inputPath],
      { timeout: FFPROBE_TIMEOUT_MS, maxBuffer: MAX_BUFFER },
    );
    const { format, streams } = JSON.parse(stdout) as {
      format?: { format_name?: string };
      streams?: { width?: number; height?: number }[];
    };
    return { name: format?.format_name ?? "", ...streams?.[0] };
  } catch (err) {
    // An exit code is ffprobe's own answer; a timeout or a missing program is not about the file.
    if (typeof (err as { code?: unknown }).code === "number") throw new MediaRejectedError("Not a video or a picture.");
    throw err;
  }
}

/** Within `POSTER_SIZE` both ways, never enlarged. */
const FIT = `scale='min(${POSTER_SIZE},iw)':'min(${POSTER_SIZE},ih)':force_original_aspect_ratio=decrease`;
const still = (outDir: string) => ["-vf", FIT, "-frames:v", "1", "-q:v", "3", path.join(outDir, "poster.jpg")];

/** Rejects with `MediaRejectedError` what is neither a video nor a picture we can read. */
export const renderPreview: RenderPreview = async (inputPath, outDir) => {
  const format = await probeFormat(inputPath);
  if (PICTURE_DEMUXERS.has(format.name)) {
    const { width = 0, height = 0 } = format;
    if (width < 1 || height < 1 || width * height > MAX_PICTURE_PIXELS) throw new MediaRejectedError("The picture is too large.");
    await ffmpeg(["-f", format.name, "-i", inputPath, ...VIDEO_ONLY, ...still(outDir)], ffmpegTimeoutMs(0));
    return { poster: "poster.jpg", proxy: null, width, height, durationMs: null };
  }

  const video = await probeVideoMetadata(inputPath);
  const timeout = ffmpegTimeoutMs(video.durationMs);
  const input = ["-f", video.demuxer, "-i", inputPath];
  await ffmpeg(["-ss", video.durationMs >= 2000 ? "1" : "0", ...input, ...VIDEO_ONLY, ...still(outDir)], timeout);
  await ffmpeg(
    [
      ...input,
      "-map", "0:v:0",
      ...(video.hasAudio ? ["-map", "0:a:0"] : []),
      "-vf", `scale=-2:'min(${PROXY_HEIGHT},trunc(ih/2)*2)'`,
      "-fps_mode", "cfr",
      "-r", `${video.proxyFpsNum}/${video.proxyFpsDen}`,
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-profile:v", "main",
      // Camera originals are often 10-bit 4:2:2, which browsers do not play.
      "-pix_fmt", "yuv420p",
      "-crf", "23",
      "-maxrate", "2996k",
      "-bufsize", "4200k",
      ...(video.hasAudio ? ["-c:a", "aac", "-b:a", "128k", "-ac", "2"] : ["-an"]),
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
