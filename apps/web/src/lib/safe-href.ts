/**
 * The only addresses a link of a script may lead to. A document is written by others, so
 * anything else (`javascript:`, `data:`, `vbscript:`, a relative path) is no link at all.
 */
const ALLOWED = new Set(["http:", "https:", "mailto:"]);

export function safeHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  try {
    // Parsed as the browser will: it drops the tabs and newlines that would hide a scheme.
    const url = new URL(href);
    return ALLOWED.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}
