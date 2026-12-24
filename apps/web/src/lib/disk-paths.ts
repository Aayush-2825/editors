/** Where the files of a raw folder go on a disk: names it can hold, and no two the same. */

/** Windows gives these to devices and to its own files, with any extension. */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|desktop\.ini|thumbs\.db)(\.|$)/i;

/** One part of a path as a disk, and the browser before it, takes it. Never empty. */
export function diskName(name: string): string {
  const clean = name
    // What cannot be seen, but not the joiners that Indic scripts and emoji need.
    .replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Noncharacter_Code_Point}]/gu, "")
    .replace(/["*?<>|:\\/]/g, "_")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  if (clean === "") return "file";
  return RESERVED.test(clean) ? `_${clean}` : clean;
}

/** Windows and macOS take names that differ in capitals or in how an accent is written for one. */
const keyOf = (parts: readonly string[]) => parts.join("/").normalize("NFC").toLowerCase();

/** `A001.mov` with `3f9c` becomes `A001 (3f9c).mov`. */
function withMark(name: string, mark: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${mark})${name.slice(dot)}` : `${name} (${mark})`;
}

/**
 * The parts of each file's path. The first of those that would share one keeps it; the
 * others get the end of their id, more of it if that is taken too. The same list gives
 * the same names.
 */
export function diskPaths(files: readonly { id: string; path: string }[]): Map<string, string[]> {
  const placed = files.map(({ id, path }) => ({ id, parts: path.split("/").map(diskName) }));
  const taken = new Set<string>();
  // A folder keeps its name before any file does.
  for (const { parts } of placed) parts.slice(0, -1).forEach((_, index) => taken.add(keyOf(parts.slice(0, index + 1))));

  const paths = new Map<string, string[]>();
  const clashing = placed.filter(({ id, parts }) => {
    const key = keyOf(parts);
    if (taken.has(key)) return true;
    taken.add(key);
    paths.set(id, parts);
    return false;
  });
  for (const { id, parts } of clashing) {
    // The end: ids made at one moment begin alike.
    const letters = id.replace(/[^a-z0-9]/gi, "");
    const folder = parts.slice(0, -1);
    const marks = [letters.slice(-6), letters.slice(-12), letters];
    for (let count = 0; ; count += 1) {
      const own = [...folder, withMark(parts.at(-1)!, marks[count] ?? `${letters}-${count}`)];
      if (taken.has(keyOf(own))) continue;
      taken.add(keyOf(own));
      paths.set(id, own);
      break;
    }
  }
  return paths;
}
