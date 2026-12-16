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

/** Bump when the encode output changes; a re-run under a new value writes a new prefix. */
export const DERIVED_PIPELINE_VERSION = "p1";

/** `workspaces/{ws}/derived/{versionId}/{pipelineVersion}` (no trailing slash): HLS, poster and sprite output. */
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
  if (key.includes("\\") || key.includes("//") || key.includes("?") || key.includes("#")) return false;
  return key.split("/").every((segment) => segment !== "." && segment !== "..");
}

/** True for any plain key under this workspace's `workspaces/{ws}/` root (originals, uploads, derived). */
export function isWorkspaceObjectKey(key: string | null | undefined, workspaceId: string): key is string {
  if (!key || !key.startsWith(`workspaces/${workspaceId}/`)) return false;
  if (key.includes("\\") || key.includes("//") || key.includes("?") || key.includes("#")) return false;
  return key.split("/").every((segment) => segment !== "." && segment !== "..");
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
