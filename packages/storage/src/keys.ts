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
