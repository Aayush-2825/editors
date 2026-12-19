/**
 * "Is this a new cut of that one?" for the upload suggestion (D11). It only
 * ever suggests, so it prefers silence to a wrong name.
 */
import { VIDEO_CONTENT_TYPES } from "@repo/shared";

export const DUPLICATE_NAME_RATIO = 0.8;

/** A trailing `v2`, `final` or `(1)`: the marker of a revision, not part of the name. */
const VERSION_MARKER = /(?:(?:^|[\s_.-]+)(?:v\d+|final)|[\s_.-]*\(\d+\))$/;

export function normalizeCutName(name: string): string {
  let base = name.trim().toLowerCase();
  const dot = base.lastIndexOf(".");
  if (dot > 0 && base.slice(dot + 1) in VIDEO_CONTENT_TYPES) base = base.slice(0, dot);
  for (let next = base.replace(VERSION_MARKER, ""); next && next !== base; next = base.replace(VERSION_MARKER, "")) {
    base = next;
  }
  return base.replace(/[\s_.-]+/g, " ").trim();
}

const numbers = (name: string) => (name.match(/\d+/g) ?? []).map(Number).join(",");

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length]!;
}

/** 0 to 1. Names whose numbers differ ("Reel 1", "Reel 2") are never the same cut. */
export function nameSimilarity(first: string, second: string): number {
  const a = normalizeCutName(first);
  const b = normalizeCutName(second);
  if (numbers(a) !== numbers(b)) return 0;
  const longest = Math.max(a.length, b.length);
  if (longest === 0) return 0;
  // The distance is at least the difference in length.
  if (Math.min(a.length, b.length) / longest < DUPLICATE_NAME_RATIO) return 0;
  return 1 - editDistance(a, b) / longest;
}
