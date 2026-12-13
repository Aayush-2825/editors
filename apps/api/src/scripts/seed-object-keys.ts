import { buildOriginalVideoKey, buildPreviewPrefix } from "@repo/storage";

/**
 * The only place the seed decides where media lives.
 *
 * TEMPORARY (until A7): uses today's key helpers, whose layout contains the
 * version number and file name. ARCHITECTURE v1.3 F2 replaces this with
 * `workspaces/{ws}/uploads/{sessionId}/original` and
 * `workspaces/{ws}/derived/{versionId}/{pipelineVersion}/`; A7 swaps this
 * function and nothing else in the seed.
 */
export function seedObjectKeys(input: {
  workspaceId: string;
  assetId: string;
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
    previewPrefix: buildPreviewPrefix(input.workspaceId, input.assetId, input.versionNumber),
  };
}
