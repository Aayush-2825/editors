/**
 * Rewrites HLS master/variant playlists and WebVTT sprite sheets so `hls.js`
 * fetches media segments directly from quantized-TTL presigned R2/MinIO URLs
 * without proxying media bytes through the API server.
 */
import { isSafeRelativePath, type StorageClient } from "@repo/storage";
import type { Redis } from "ioredis";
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

/** Signs every line at once; the lines keep their order. */
export async function rewriteVariantPlaylist(
  content: string,
  signObjectPath: (relativePath: string) => Promise<string>,
): Promise<string> {
  const lines = await Promise.all(
    content.split(/\r?\n/).map(async (line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("#EXT-X-MAP:")) {
        const uri = /URI="([^"]+)"/.exec(trimmed)?.[1];
        if (!uri) return line;
        const signed = await signObjectPath(plainPath(uri));
        return trimmed.replace(/URI="[^"]+"/, () => `URI="${signed}"`);
      }
      if (!trimmed || trimmed.startsWith("#")) return line;
      return signObjectPath(plainPath(trimmed));
    }),
  );
  return lines.join("\n");
}

export async function rewriteVttSprite(
  content: string,
  signObjectPath: (relativePath: string) => Promise<string>,
): Promise<string> {
  const sheets = new Map<string, Promise<string>>();
  const lines = await Promise.all(
    content.split(/\r?\n/).map(async (line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed === "WEBVTT" || trimmed.includes("-->") || /^\d+$/.test(trimmed)) return line;

      const hashIdx = trimmed.indexOf("#");
      const filePart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
      const fragmentPart = hashIdx >= 0 ? trimmed.slice(hashIdx) : "";
      if (!/\.(png|jpg|jpeg|webp)$/i.test(filePart)) return line;

      let signed = sheets.get(filePart);
      if (!signed) {
        signed = signObjectPath(plainPath(filePart));
        sheets.set(filePart, signed);
      }
      return `${await signed}${fragmentPart}`;
    }),
  );
  return lines.join("\n");
}

const MANIFEST_SECONDS = 3600;
/** A two hour playlist is about 100 KB; anything far beyond that is not one, and is not kept. */
const MANIFEST_MAX_LENGTH = 512 * 1024;

/**
 * The stored text of a playlist or sprite list. It never changes under its key, so Redis keeps it for
 * an hour, as stored: unsigned, and read only after the caller was allowed to see the version. Without
 * a Redis that answers it comes from storage, as before.
 */
export async function readManifest(
  storage: Pick<StorageClient, "getObjectText">,
  objectKey: string,
  redis?: Pick<Redis, "status" | "get" | "set">,
): Promise<string> {
  // A command sent to a Redis that is away waits for it to come back.
  const cache = redis?.status === "ready" ? redis : undefined;
  const cacheKey = `hls:manifest:${objectKey}`;
  const kept = await cache?.get(cacheKey).catch(() => null);
  if (kept) return kept;
  const text = await storage.getObjectText(objectKey);
  if (text && text.length <= MANIFEST_MAX_LENGTH) await cache?.set(cacheKey, text, "EX", MANIFEST_SECONDS).catch(() => undefined);
  return text;
}
