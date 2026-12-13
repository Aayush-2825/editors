import type { ShareLinkScopeType } from "@repo/shared";

/**
 * JSON wire names that predate the A4.2 renames (ARCHITECTURE §7.1). Responses
 * keep them; only the storage changed.
 */

/** `durationMs` from the frame count and rational frame rate; null until probed. */
export function durationMsOf(version: {
  durationFrames: number | null;
  fpsNum: number | null;
  fpsDen: number | null;
}): number | null {
  const { durationFrames, fpsNum, fpsDen } = version;
  if (durationFrames === null || !fpsNum || !fpsDen) return null;
  return Math.round((durationFrames * fpsDen * 1000) / fpsNum);
}

/**
 * A deliverable row as the `asset` the API has always returned. Visibility now
 * lives on versions, so the caller passes whether any version is client-visible.
 */
export function toAssetWire<Row extends { name: string }>(
  row: Row,
  options: { isClientVisible: boolean },
) {
  const { name, ...rest } = row;
  return {
    ...rest,
    title: name,
    assetKind: "edit" as const,
    isClientVisible: options.isClientVisible,
  };
}

/**
 * The `scope` the API has always returned. A project-wide link was stored as
 * `folder` with no folder name.
 */
export function shareScopeWire(scopeType: ShareLinkScopeType): "video" | "folder" {
  return scopeType === "deliverable" ? "video" : "folder";
}
