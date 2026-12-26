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

/** The same for a narrow column: "7m ago", "3h ago", "2d ago". */
export function ago(iso: string, now = Date.now()): string {
  const gone = now - new Date(iso).getTime();
  if (gone >= DAY) return `${Math.floor(gone / DAY)}d ago`;
  if (gone >= HOUR) return `${Math.floor(gone / HOUR)}h ago`;
  return gone >= MINUTE ? `${Math.floor(gone / MINUTE)}m ago` : "just now";
}

export const isPast = (iso: string) => new Date(iso).getTime() < Date.now();
