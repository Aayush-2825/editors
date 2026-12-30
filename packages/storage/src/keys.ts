/**
 * Deterministic object storage key builders separating billed originals
 * from platform-generated HLS preview assets (`previews/`).
 */

export function sanitizeStorageFileName(fileName: string): string {
  const cleaned = fileName
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 120) : "video.mp4";
}

export function buildOriginalVideoKey(
  workspaceId: string,
  assetId: string,
  versionNumber: number,
  fileName: string,
): string {
  return `workspaces/${workspaceId}/originals/${assetId}/v${versionNumber}/${sanitizeStorageFileName(fileName)}`;
}

export function buildPreviewPrefix(
  workspaceId: string,
  assetId: string,
  versionNumber: number,
): string {
  return `workspaces/${workspaceId}/previews/${assetId}/v${versionNumber}`;
}

/** Encoded `.`, `/` and `\` (any case): a signer or proxy that decodes later would turn them into traversal. */
const ENCODED_PATH_CHARS = /%(?:2e|2f|5c)/i;

/** No backslash, empty segment, `?`, `#`, encoded dot or separator, and no `.` or `..` segment. */
export function isPlainKeySyntax(key: string): boolean {
  if (key.includes("\\") || key.includes("//") || key.includes("?") || key.includes("#")) return false;
  if (ENCODED_PATH_CHARS.test(key)) return false;
  return key.split("/").every((segment) => segment !== "." && segment !== "..");
}

/**
 * A relative path read from a stored playlist (a segment or sprite name) before it is joined to a
 * folder and signed. Plain segments only: no `..`, absolute or URL form, query, fragment or encoding tricks.
 */
export function isSafeRelativePath(rel: string): boolean {
  if (!rel || rel.startsWith("/") || rel.includes("..")) return false;
  return isPlainKeySyntax(rel);
}

/**
 * Bump when the encode output changes; a re-run under a new value writes a new prefix. Every row
 * stores its own full keys, so what `p1` made (4 s segments, JPEG poster, sprites) stays readable.
 */
export const DERIVED_PIPELINE_VERSION = "p2";

/**
 * How a browser may keep a derived object: a key's content never changes once a row names it.
 * `private`, because what may be seen is decided for each person.
 */
export const DERIVED_CACHE_CONTROL = "private, max-age=31536000, immutable";

/** `workspaces/{ws}/derived/{versionId}/{pipelineVersion}` (no trailing slash): HLS and poster output. */
export function buildDerivedPrefix(
  workspaceId: string,
  versionId: string,
  pipelineVersion: string = DERIVED_PIPELINE_VERSION,
): string {
  return `workspaces/${workspaceId}/derived/${versionId}/${pipelineVersion}`;
}

/** `workspaces/{ws}/derived/`: the only prefix a stored derived key of that workspace may lie under. */
export function buildWorkspaceDerivedRoot(workspaceId: string): string {
  return `workspaces/${workspaceId}/derived/`;
}

/**
 * True only for a key under this workspace's derived root with plain segments. A stored key is
 * data: a poisoned row must not make a route read, sign or delete another workspace's object.
 */
export function isWorkspaceDerivedKey(key: string | null | undefined, workspaceId: string): key is string {
  if (!key || !key.startsWith(buildWorkspaceDerivedRoot(workspaceId))) return false;
  return isPlainKeySyntax(key);
}

/** True for any plain key under this workspace's `workspaces/{ws}/` root (originals, uploads, derived). */
export function isWorkspaceObjectKey(key: string | null | undefined, workspaceId: string): key is string {
  if (!key || !key.startsWith(`workspaces/${workspaceId}/`)) return false;
  return isPlainKeySyntax(key);
}

/** The folder of a validated derived key, without trailing slash (siblings live under it). */
export function derivedKeyDirectory(key: string): string {
  return key.slice(0, key.lastIndexOf("/"));
}

export function isPreviewObjectKey(key: string): boolean {
  return /^workspaces\/[^/]+\/previews\//.test(key);
}

/** `workspaces/{ws}/uploads/{sessionId}/`: the only prefix an upload janitor or signer may touch. */
export function buildUploadSessionPrefix(workspaceId: string, sessionId: string): string {
  return `workspaces/${workspaceId}/uploads/${sessionId}/`;
}

export function buildUploadObjectKey(workspaceId: string, sessionId: string): string {
  return `${buildUploadSessionPrefix(workspaceId, sessionId)}original`;
}

/** True only when `key` is exactly the original of this session in this workspace. */
export function isSessionObjectKey(key: string, workspaceId: string, sessionId: string): boolean {
  return key === buildUploadObjectKey(workspaceId, sessionId);
}

/** Throws unless every key lies under the session prefix. Call before any delete or abort. */
export function assertUnderSessionPrefix(keys: readonly string[], workspaceId: string, sessionId: string): void {
  const prefix = buildUploadSessionPrefix(workspaceId, sessionId);
  for (const key of keys) {
    if (!key.startsWith(prefix) || key.includes("..")) {
      throw new Error(`Refusing to touch ${key}: not under ${prefix}`);
    }
  }
}

/** Where the upload and the renditions of one frame image live. */
export function buildStoryboardImageKeys(workspaceId: string, storyboardId: string, imageId: string) {
  const folder = `workspaces/${workspaceId}/storyboards/${storyboardId}/${imageId}`;
  return { original: `${folder}/original`, display: `${folder}/display.webp`, thumb: `${folder}/thumb.webp` };
}

export const buildStoryboardExportKey = (workspaceId: string, storyboardId: string, exportId: string) => `workspaces/${workspaceId}/storyboards/${storyboardId}/exports/${exportId}.pdf`;

/**
 * The key an address names in our own bucket, or `null` for any other address:
 * a bare key, `s3://bucket/key`, or a URL of the bucket on the storage host.
 */
export function objectKeyOfAddress(address: string, at: { readonly endpoint: string; readonly bucket: string }): string | null {
  if (/^\/?workspaces\//.test(address)) return address.replace(/^\//, "");
  let url: URL;
  let endpoint: URL;
  try {
    url = new URL(address);
    endpoint = new URL(at.endpoint);
  } catch {
    return null;
  }
  let path: string;
  try {
    path = decodeURIComponent(url.pathname).slice(1);
  } catch {
    return null;
  }
  if (url.protocol === "s3:") return url.host === at.bucket ? path : null;
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.host === `${at.bucket}.${endpoint.host}`) return path;
  return url.host === endpoint.host && path.startsWith(`${at.bucket}/`) ? path.slice(at.bucket.length + 1) : null;
}
