/**
 * Frame timing (ARCHITECTURE §9.2). Comments are stored as source frame numbers;
 * these are the only conversions between a frame and a time.
 *
 * `offset` is the `mediaTime` of the preview's first frame: a preview does not
 * have to start at 0, so the player measures it and applies it in both
 * directions. The stored frame never includes it.
 */

/** Exact rate as `versions.fps_num` / `fps_den`; never a rounded number. */
export interface FrameRate {
  readonly num: number;
  readonly den: number;
}

/** A presented frame's `requestVideoFrameCallback` `metadata.mediaTime`. */
export function frameFromMediaTime(time: number, rate: FrameRate, offset = 0): number {
  return Math.max(0, Math.round(((time - offset) * rate.num) / rate.den));
}

/** `currentTime` is anywhere inside a frame, so it rounds down (fallback only). */
export function frameFromCurrentTime(time: number, rate: FrameRate, offset = 0): number {
  return Math.max(0, Math.floor(((time - offset) * rate.num) / rate.den + 1e-6));
}

/** The centre of the frame, half a frame of margin each side. */
export function seekTimeForFrame(frame: number, rate: FrameRate, offset = 0): number {
  return offset + ((frame + 0.5) * rate.den) / rate.num;
}

/** Whole milliseconds at which a frame starts. */
export function timestampMsForFrame(frame: number, rate: FrameRate): number {
  return Math.round((frame * rate.den * 1000) / rate.num);
}

/** The counting base of non-drop-frame timecode. */
export function nominalFps(rate: FrameRate): number {
  return Math.round(rate.num / rate.den);
}

/** Non-drop-frame `HH:MM:SS:FF`, counted from frames rather than the clock. */
export function formatFrameTimecode(frame: number, rate: FrameRate): string {
  const fps = nominalFps(rate);
  const total = Math.floor(frame / fps);
  const pad = (n: number) => String(n).padStart(2, "0");
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60, frame % fps].map(pad).join(":");
}

/** The preview's rate: halved while above 60 fps, as the worker encodes it. */
export function proxyRate(rate: FrameRate): FrameRate {
  let { num, den } = rate;
  while (num / den > 60) {
    if (num % 2 === 0) num /= 2;
    else den *= 2;
  }
  return { num, den };
}

/** `0 … durationFrames − 1`; only the lower bound while the length is unknown. */
export function clampFrame(frame: number, durationFrames: number | null): number {
  const upper = durationFrames ? durationFrames - 1 : frame;
  return Math.max(0, Math.min(frame, upper));
}

const zoneFormats = new Map<string, Intl.DateTimeFormat>();

function zoneFormat(timeZone: string) {
  // Building one is far dearer than using it.
  let format = zoneFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    zoneFormats.set(timeZone, format);
  }
  return format;
}

/**
 * The calendar day of an instant in a zone (as that date's UTC midnight), its
 * weekday (Monday 0) and the zone's offset from UTC then.
 */
export function inZone(date: Date, timeZone: string) {
  const parts = zoneFormat(timeZone).formatToParts(date);
  const part = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const day = Date.UTC(part("year"), part("month") - 1, part("day"));
  const wall = day + ((part("hour") * 60 + part("minute")) * 60 + part("second")) * 1000;
  return { day, weekday: (new Date(day).getUTCDay() + 6) % 7, offset: wall - Math.floor(date.getTime() / 1000) * 1000 };
}

/** The calendar day of an instant in a zone, `YYYY-MM-DD`. */
export function dayIn(date: Date, timeZone: string): string {
  return new Date(inZone(date, timeZone).day).toISOString().slice(0, 10);
}

/** Monday 00:00 of the week `now` is in, by the clocks of `timeZone`. */
export function startOfWeek(now: Date, timeZone: string): Date {
  const { day, weekday } = inZone(now, timeZone);
  return instantAt(day - weekday * 86_400_000, timeZone);
}

/** The instant the clocks of `timeZone` show `wall`, a date and time written as if UTC. */
export function instantAt(wall: number, timeZone: string): Date {
  // The offset there may differ from the one at the first guess (daylight saving).
  const guess = wall - inZone(new Date(wall), timeZone).offset;
  return new Date(wall - inZone(new Date(guess), timeZone).offset);
}

/** Monday 00:00 of the week after the one `now` is in. */
export function startOfNextWeek(now: Date, timeZone: string): Date {
  // Eight days on is in the next week, however long this week's days were.
  return startOfWeek(new Date(startOfWeek(now, timeZone).getTime() + 8 * 86_400_000), timeZone);
}

/** The `count` calendar days of a zone that end on the day `now` is in, oldest first. */
export function lastDays(now: Date, count: number, timeZone: string): string[] {
  const today = inZone(now, timeZone).day;
  return Array.from({ length: count }, (_, i) => new Date(today - (count - 1 - i) * 86_400_000).toISOString().slice(0, 10));
}
