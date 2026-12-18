/**
 * One file through an upload session (A7a): initiate with an Idempotency-Key,
 * let headless Uppy (`@uppy/aws-s3`, `signRequest`) put the parts straight to
 * storage, then complete. Every request Uppy wants signed goes to our API, which
 * refuses anything but this session's own multipart shapes.
 */
import AwsS3 from "@uppy/aws-s3";
import Uppy from "@uppy/core";
import type { CreateUploadInput, SignUploadRequest, UploadResult } from "@repo/shared";
import { api, ApiClientError, type UploadSession } from "./api-client";

export type UploadTarget =
  | { intent: "new_deliverable"; projectId: string; newDeliverableName: string; folderName?: string | null; taskId?: string | null; isClientVisible?: boolean }
  | { intent: "new_version"; projectId: string; targetDeliverableId: string; isClientVisible?: boolean }
  | { intent: "project_file"; projectId: string; taskId?: string | null; projectFileKind?: "reference" | "other" };

export interface UploadFileOptions {
  file: File;
  target: UploadTarget;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  /** Reused when the same selection is retried, so a retry never reserves twice. */
  idempotencyKey?: string;
}

const COMPLETE_RETRIES = 6;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The API refuses with these when storage has not shown the finished object yet. */
async function completeWithRetry(id: string): Promise<UploadResult> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return (await api.completeUpload(id)).result;
    } catch (err) {
      const notYet = err instanceof ApiClientError && (err.code === "UPLOAD_NOT_FINALIZED" || err.code === "UPLOAD_COMPLETING");
      if (!notYet || attempt >= COMPLETE_RETRIES) throw err;
      await sleep(1_000 * (attempt + 1));
    }
  }
}

export async function uploadFile(options: UploadFileOptions): Promise<UploadResult> {
  const { file, target, onProgress, signal } = options;
  const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
  const body = {
    ...target,
    fileName: file.name,
    size: file.size,
    mime: file.type,
  } as CreateUploadInput;
  const session: UploadSession = await api.createUpload(body, idempotencyKey);

  const uppy = new Uppy({ autoProceed: false, allowMultipleUploadBatches: false });
  let started = false;
  const cancel = () => uppy.cancelAll();
  signal?.addEventListener("abort", cancel);
  try {
    uppy.use(AwsS3, {
      shouldUseMultipart: () => true,
      getChunkSize: () => session.partSizeBytes,
      generateObjectKey: () => session.objectKey,
      async signRequest(request: SignUploadRequest) {
        // The first request that carries a multipart id tells the API about it, once.
        if (request.uploadId && !started) {
          await api.markUploadStarted(session.id, request.uploadId);
          started = true;
        }
        const { method, key, contentType, uploadId, partNumber } = request;
        return api.signUpload(session.id, {
          method,
          key,
          ...(contentType ? { contentType } : {}),
          ...(uploadId ? { uploadId } : {}),
          ...(partNumber ? { partNumber } : {}),
        });
      },
    });
    uppy.on("progress", (percent) => onProgress?.(percent));
    uppy.addFile({ name: file.name, type: file.type || "application/octet-stream", data: file });

    const outcome = await uppy.upload();
    if (signal?.aborted) throw new DOMException("Upload cancelled.", "AbortError");
    const failure = outcome?.failed?.[0];
    if (failure) throw new Error(failure.error ?? "Upload failed.");
    return await completeWithRetry(session.id);
  } catch (err) {
    // Frees the reserved quota now; the janitor would do it within the day.
    await api.abortUpload(session.id).catch(() => undefined);
    throw err;
  } finally {
    signal?.removeEventListener("abort", cancel);
    uppy.destroy();
  }
}
