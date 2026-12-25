/** What a browser would take for another host, or drop from an address before reading it. */
const UNSAFE = /[\\\p{Cc}]/u;
/** An empty first segment names a host; dot segments can uncover one. */
const LEAVES = /^\/\/|(?:^|\/)\.{1,2}(?:\/|$)/;

/**
 * A path on this very site to send somebody on to, or null when it is anything else.
 *
 * Browsers read `\` as `/`, and drop tabs and line feeds, so `/\evil.com` and `/<tab>/evil.com`
 * are the same as `//evil.com`: another host. The path is checked as written and once decoded,
 * because whatever carries it on may decode it. After the `?` only what is written counts: a
 * search for `%5C` is one.
 */
export function safeRedirectPath(raw: string | null | undefined): string | null {
  const path = raw?.trim();
  if (!path?.startsWith("/") || UNSAFE.test(path)) return null;
  const pathname = path.split(/[?#]/, 1)[0]!;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  return [pathname, decoded].some((form) => UNSAFE.test(form) || LEAVES.test(form)) ? null : path;
}
