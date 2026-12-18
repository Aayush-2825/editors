import { isPlainKeySyntax } from "@repo/storage";

/**
 * Pure media rules for the worker (ARCHITECTURE §9.1 and §9.3). The worker is the backstop: the
 * API checks file names and sizes, but only ffprobe says what is actually inside the file.
 */

export class MediaRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MediaRejectedError";
  }
}

export interface Rational {
  num: number;
  den: number;
}

/** ffprobe `format_name` is a comma list of demuxer names (`mov,mp4,m4a,3gp,3g2,mj2`). */
const CONTAINER_DEMUXERS: Readonly<Record<string, string>> = {
  mov: "mov", // mp4, m4v and mov share this demuxer; ffprobe cannot tell them apart
  mp4: "mov",
  matroska: "matroska", // mkv and webm
  webm: "matroska",
  avi: "avi",
  mpegts: "mpegts", // mts and m2ts
  mxf: "mxf",
};

const VIDEO_CODECS: ReadonlySet<string> = new Set(["h264", "hevc", "prores", "dnxhd", "vp9", "av1"]);
const AUDIO_CODECS: ReadonlySet<string> = new Set(["aac", "mp3", "opus"]);

function isAllowedAudio(codec: string): boolean {
  return AUDIO_CODECS.has(codec) || codec.startsWith("pcm_");
}

export interface ProbedStreams {
  formatName: string | undefined;
  videoCodec: string | undefined;
  /** Codec of the first audio stream, the only one the encode maps. */
  audioCodec: string | undefined;
}

/** Returns the ffmpeg demuxer to force with `-f`, or throws when the container or a codec is not allowed. */
export function assertAllowedMedia(probed: ProbedStreams): string {
  const demuxer = (probed.formatName ?? "")
    .split(",")
    .map((name) => CONTAINER_DEMUXERS[name.trim()])
    .find((value) => value !== undefined);
  if (!demuxer) {
    throw new MediaRejectedError(`Unsupported container "${probed.formatName ?? "unknown"}".`);
  }
  if (!probed.videoCodec || !VIDEO_CODECS.has(probed.videoCodec)) {
    throw new MediaRejectedError(`Unsupported video codec "${probed.videoCodec ?? "none"}".`);
  }
  if (probed.audioCodec !== undefined && !isAllowedAudio(probed.audioCodec)) {
    throw new MediaRejectedError(`Unsupported audio codec "${probed.audioCodec}".`);
  }
  return demuxer;
}

export const MAX_PROXY_FPS = 60;
/** Above this a "frame rate" is a container artefact, not footage. */
export const MAX_SOURCE_FPS = 1000;
const MAX_INT32 = 2_147_483_647;

const STANDARD_RATES: readonly Rational[] = [
  { num: 24000, den: 1001 },
  { num: 24, den: 1 },
  { num: 25, den: 1 },
  { num: 30000, den: 1001 },
  { num: 30, den: 1 },
  { num: 50, den: 1 },
  { num: 60000, den: 1001 },
  { num: 60, den: 1 },
];

/** ffprobe rates are `num/den`; `0/0` and non-positive values are not rates. */
export function parseRational(raw: string | undefined): Rational | null {
  const [num, den = 1] = (raw ?? "").split("/").map(Number);
  if (Number.isSafeInteger(num) && Number.isSafeInteger(den) && num! > 0 && den > 0) return { num: num!, den };
  return null;
}

const value = (rate: Rational) => rate.num / rate.den;

export interface FrameRateDecision {
  /** The source's timing as stored (a VFR source is snapped to a standard rate). */
  source: Rational;
  /** The constant rate the proxy is encoded at: the source rate, never above 60 fps. */
  proxy: Rational;
  vfr: boolean;
}

/**
 * §9.1. VFR when `|r − avg| / avg > 0.01`. A VFR source takes `avg_frame_rate` snapped to the nearest
 * standard rate (phone footage reports bogus `r_frame_rate` such as 600/1 or 90000/1). The proxy rate
 * is clamped to 60 fps by halving, so cadence is kept (119.88 becomes 59.94). A source with no usable
 * rate is rejected rather than transcoded at a made-up one.
 */
export function decideFrameRate(input: { rFrameRate?: string; avgFrameRate?: string }): FrameRateDecision {
  const r = parseRational(input.rFrameRate);
  const avg = parseRational(input.avgFrameRate);

  let source: Rational;
  let vfr = false;
  if (r && avg) {
    vfr = Math.abs(value(r) - value(avg)) / value(avg) > 0.01;
    if (vfr && value(avg) < 1) throw new MediaRejectedError("The variable frame rate could not be determined.");
    source = vfr ? snapToStandard(avg) : r;
  } else if (r ?? avg) {
    // Only one rate is reported: nothing to compare, so it is taken as constant.
    source = (r ?? avg)!;
  } else {
    throw new MediaRejectedError("The video has no usable frame rate.");
  }
  assertSaneRate(source);

  let proxy = reduce(source);
  while (value(proxy) > MAX_PROXY_FPS + 1e-6) proxy = reduce({ num: proxy.num, den: proxy.den * 2 });
  assertSaneRate(proxy);
  return { source, proxy, vfr };
}

/** The rate that is stored and encoded must be a plausible one that fits a 32-bit rational. */
function assertSaneRate(rate: Rational): void {
  if (rate.num > MAX_INT32 || rate.den > MAX_INT32) {
    throw new MediaRejectedError("The frame rate is out of range.");
  }
  if (value(rate) < 1) throw new MediaRejectedError("The frame rate is below 1 fps.");
  if (value(rate) > MAX_SOURCE_FPS) throw new MediaRejectedError("The frame rate is above 1000 fps.");
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

function reduce(rate: Rational): Rational {
  const divisor = gcd(rate.num, rate.den);
  return { num: rate.num / divisor, den: rate.den / divisor };
}

function snapToStandard(rate: Rational): Rational {
  const target = value(rate);
  let best = STANDARD_RATES[0]!;
  for (const candidate of STANDARD_RATES) {
    if (Math.abs(value(candidate) - target) < Math.abs(value(best) - target)) best = candidate;
  }
  return best;
}

/**
 * The payload is data from a queue: before any download or upload, prove the job only touches this
 * workspace. `previewPrefix` must be this version's derived folder; the original must be this workspace's.
 */
export function assertJobKeys(job: {
  workspaceId: string;
  versionId: string;
  originalObjectKey: string;
  previewPrefix: string;
}): void {
  const derivedRoot = `workspaces/${job.workspaceId}/derived/${job.versionId}/`;
  if (!job.previewPrefix.startsWith(derivedRoot) || !isPlainKeySyntax(job.previewPrefix) || job.previewPrefix.endsWith("/")) {
    throw new MediaRejectedError("The output prefix is not this version's derived folder.");
  }
  if (!job.originalObjectKey.startsWith(`workspaces/${job.workspaceId}/`) || !isPlainKeySyntax(job.originalObjectKey)) {
    throw new MediaRejectedError("The original is not in this workspace.");
  }
}
