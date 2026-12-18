import { cn } from "@/lib/cn";

const pad = (n: number) => String(n).padStart(2, "0");

export type TimecodeFormat = "list" | "player";

export interface FormatTimecodeOptions {
  format?: TimecodeFormat;
  /** Frames per second of the version; required for `player`. */
  fps?: number;
}

/**
 * `MM:SS` in lists, `MM:SS:FF` in the player and when editing a comment time
 * (DESIGN_SYSTEM 5). Input is milliseconds. Past an hour the hours lead: `H:MM:SS`.
 */
export function formatTimecode(
  ms: number,
  { format = "list", fps = 30 }: FormatTimecodeOptions = {},
): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalSeconds = Math.floor(safe / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const head = hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
  if (format === "list") return head;
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const frame = Math.min(Math.floor(((safe % 1000) / 1000) * rate), Math.ceil(rate) - 1);
  return `${head}:${pad(frame)}`;
}

export interface TimecodeProps extends FormatTimecodeOptions {
  ms: number;
  className?: string;
}

export function Timecode({ ms, format = "list", fps, className }: TimecodeProps) {
  return (
    <span className={cn("font-mono text-mono text-fg-secondary", className)}>
      {formatTimecode(ms, { format, fps })}
    </span>
  );
}
