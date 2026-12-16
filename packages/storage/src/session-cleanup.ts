import type { StorageClient } from "./client.js";
import { assertUnderSessionPrefix, buildUploadObjectKey, buildUploadSessionPrefix } from "./keys.js";

/**
 * Removes what an upload session left in storage: every open multipart upload
 * under its prefix and the object itself. Only keys derived from the session's
 * own key are touched, and the prefix is asserted before any call (a session
 * row holding a foreign key never makes the janitor delete another tenant's file).
 */
export async function cleanupSessionStorage(
  storage: StorageClient,
  session: { id: string; workspaceId: string; objectKey: string; s3UploadId: string | null },
): Promise<{ abortedUploads: number; deletedObject: boolean }> {
  const key = buildUploadObjectKey(session.workspaceId, session.id);
  const prefix = buildUploadSessionPrefix(session.workspaceId, session.id);
  if (session.objectKey !== key) {
    throw new Error(`Session ${session.id} holds an unexpected object key; nothing was touched.`);
  }
  const open = await storage.listMultipartUploads(prefix);
  const uploads = new Map(open.map((u) => [u.uploadId, u.key]));
  if (session.s3UploadId && !uploads.has(session.s3UploadId)) uploads.set(session.s3UploadId, key);
  assertUnderSessionPrefix([key, ...uploads.values()], session.workspaceId, session.id);

  let abortedUploads = 0;
  for (const [uploadId, uploadKey] of uploads) {
    try {
      await storage.abortMultipartUpload(uploadKey, uploadId);
      abortedUploads += 1;
    } catch (err) {
      if ((err as { name?: string }).name !== "NoSuchUpload") throw err;
    }
  }
  const existed = (await storage.statObject(key)) !== null;
  if (existed) await storage.deleteObjects([key]);
  return { abortedUploads, deletedObject: existed };
}
