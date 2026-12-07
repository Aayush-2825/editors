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
