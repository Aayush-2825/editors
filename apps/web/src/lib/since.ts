import { plural } from "@/lib/hierarchy";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago, in one unit: "3 days". Less than a minute is "a moment". */
export function since(iso: string, now = Date.now()): string {
  const gone = now - new Date(iso).getTime();
  if (gone >= DAY) return plural(Math.floor(gone / DAY), "day");
  if (gone >= HOUR) return plural(Math.floor(gone / HOUR), "hour");
  return gone >= MINUTE ? plural(Math.floor(gone / MINUTE), "minute") : "a moment";
}

export const isPast = (iso: string) => new Date(iso).getTime() < Date.now();
