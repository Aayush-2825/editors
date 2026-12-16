/**
 * Rewrites HLS master/variant playlists and WebVTT sprite sheets so `hls.js`
 * fetches media segments directly from quantized-TTL presigned R2/MinIO URLs
 * without proxying media bytes through the API server.
 */
import { isSafeRelativePath } from "@repo/storage";
import { ApiHttpError } from "../lib/errors.js";

/**
 * A playlist is stored data: every path in it is joined to the version's folder and signed, so a
 * poisoned one (`../`, an encoded dot or slash, a backslash, a URL, a query) must never get that far.
 */
function plainPath(rel: string): string {
  if (!isSafeRelativePath(rel)) throw new ApiHttpError(404, "MEDIA_UNAVAILABLE", "Media is not available.");
  return rel;
}

export function rewriteMasterPlaylist(
  content: string,
  buildVariantUrl: (variantPath: string) => string,
): string {
  const lines = content.split(/\r?\n/);
  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        return line;
      }
      return buildVariantUrl(plainPath(trimmed));
    })
    .join("\n");
}

export async function rewriteVariantPlaylist(
  content: string,
  signObjectPath: (relativePath: string) => Promise<string>,
): Promise<string> {
  const lines = content.split(/\r?\n/);
  const rewritten: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      rewritten.push(line);
      continue;
    }

    if (trimmed.startsWith("#EXT-X-MAP:")) {
      const match = trimmed.match(/URI="([^"]+)"/);
      if (match?.[1]) {
        const signed = await signObjectPath(plainPath(match[1]));
        rewritten.push(trimmed.replace(/URI="[^"]+"/, `URI="${signed}"`));
        continue;
      }
      rewritten.push(line);
      continue;
    }

    if (trimmed.startsWith("#")) {
      rewritten.push(line);
      continue;
    }

    rewritten.push(await signObjectPath(plainPath(trimmed)));
  }

  return rewritten.join("\n");
}

export async function rewriteVttSprite(
  content: string,
  signObjectPath: (relativePath: string) => Promise<string>,
): Promise<string> {
  const lines = content.split(/\r?\n/);
  const cache = new Map<string, string>();
  const rewritten: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (
      !trimmed ||
      trimmed === "WEBVTT" ||
      trimmed.includes("-->") ||
      /^\d+$/.test(trimmed)
    ) {
      rewritten.push(line);
      continue;
    }

    const hashIdx = trimmed.indexOf("#");
    const filePart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const fragmentPart = hashIdx >= 0 ? trimmed.slice(hashIdx) : "";

    if (/\.(png|jpg|jpeg|webp)$/i.test(filePart)) {
      let signed = cache.get(filePart);
      if (!signed) {
        signed = await signObjectPath(plainPath(filePart));
        cache.set(filePart, signed);
      }
      rewritten.push(`${signed}${fragmentPart}`);
    } else {
      rewritten.push(line);
    }
  }

  return rewritten.join("\n");
}
