import { buildDerivedPrefix, buildOriginalVideoKey } from "@repo/storage";

/**
 * The only place the seed decides where media lives. Originals keep the legacy
 * key (the seed has no upload session); derived output uses the A7b layout
 * `workspaces/{ws}/derived/{versionId}/{pipelineVersion}/`, which the playback
 * routes require.
 */
export function seedObjectKeys(input: {
  workspaceId: string;
  assetId: string;
  versionId: string;
  versionNumber: number;
  fileName: string;
}): { originalKey: string; previewPrefix: string } {
  return {
    originalKey: buildOriginalVideoKey(
      input.workspaceId,
      input.assetId,
      input.versionNumber,
      input.fileName,
    ),
    previewPrefix: buildDerivedPrefix(input.workspaceId, input.versionId),
  };
}
