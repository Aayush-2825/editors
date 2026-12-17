import { derivedKeyDirectory, isWorkspaceDerivedKey, isWorkspaceObjectKey } from "@repo/storage";
import { ApiHttpError } from "./errors.js";

/**
 * A stored `hls_master_key`, `poster_key` or `vtt_sprite_key` is data, not a trusted path. Every
 * route that reads, signs or rewrites one first proves it lies under
 * `workspaces/{this workspace}/derived/`, so a poisoned row cannot reach another workspace's media.
 * Returns the folder the version's derived files live in.
 */
export function requireDerivedFolder(key: string | null | undefined, workspaceId: string): string {
  if (!isWorkspaceDerivedKey(key, workspaceId)) {
    throw new ApiHttpError(404, "MEDIA_UNAVAILABLE", "Media is not available.");
  }
  return derivedKeyDirectory(key);
}

/** The key if it is a derived key of this workspace, else null (for optional assets such as a poster). */
export function derivedKeyOrNull(key: string | null | undefined, workspaceId: string): string | null {
  return isWorkspaceDerivedKey(key, workspaceId) ? key : null;
}

/** The stored original of a version, proven to lie under this workspace before it is signed or deleted. */
export function requireOwnObjectKey(key: string | null | undefined, workspaceId: string): string {
  if (!isWorkspaceObjectKey(key, workspaceId)) {
    throw new ApiHttpError(404, "MEDIA_UNAVAILABLE", "Media is not available.");
  }
  return key;
}

export function ownObjectKeyOrNull(key: string | null | undefined, workspaceId: string): string | null {
  return isWorkspaceObjectKey(key, workspaceId) ? key : null;
}
