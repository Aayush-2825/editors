/**
 * One file through an upload session (A7a): initiate with an Idempotency-Key,
 * let headless Uppy (`@uppy/aws-s3`, `signRequest`) put the parts straight to
 * storage, then complete. Every request Uppy wants signed goes to our API, which
 * refuses anything but this session's own multipart shapes.
 */
import AwsS3 from "@uppy/aws-s3";
import Uppy from "@uppy/core";
import type { CreateUploadInput, DuplicateSuggestion, ProjectFileKind, SignUploadRequest, UploadResult } from "@repo/shared";
import { api, ApiClientError, type UploadSession } from "./api-client";
import { patiently } from "./patiently";

export type UploadTarget =
  | { intent: "new_deliverable"; projectId: string; newDeliverableName: string; folderName?: string | null; taskId?: string | null; isClientVisible?: boolean }
  | { intent: "new_version"; projectId: string; targetDeliverableId: string; isClientVisible?: boolean }
  | { intent: "project_file"; projectId: string; taskId?: string | null; projectFileKind?: ProjectFileKind; rawFolderId?: string | null };

export interface UploadFileOptions {
  file: File;
  target: UploadTarget;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  /** Reused when the same selection is retried, so a retry never reserves twice. */
  idempotencyKey?: string;
  /** Asked before any byte is sent when the file looks like an existing cut. */
  onDuplicate?: (suggestion: DuplicateSuggestion) => Promise<DuplicateChoice>;
}

export type DuplicateChoice = "new_version" | "separate" | "cancel";

const HASH_CHUNK_BYTES = 1024 * 1024;

/** `Blob.arrayBuffer` where there is one; `FileReader` for older engines. */
const readBytes = async (blob: Blob): Promise<Uint8Array> => {
  if (typeof blob.arrayBuffer === "function") return new Uint8Array(await blob.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
};

/**
 * SHA-256 of the size, the first MiB and the last MiB: enough to recognise the
 * same file without reading all of it. Absent where the browser has no
 * `crypto.subtle` (an insecure origin), which only loses the suggestion.
 */
async function partialHashOf(file: File): Promise<string | undefined> {
  if (!globalThis.crypto?.subtle) return undefined;
  const size = new TextEncoder().encode(String(file.size));
  const head = await readBytes(file.slice(0, HASH_CHUNK_BYTES));
  const tail = await readBytes(file.slice(Math.max(0, file.size - HASH_CHUNK_BYTES)));
  const input = new Uint8Array(size.length + head.length + tail.length);
  input.set(size);
  input.set(head, size.length);
  input.set(tail, size.length + head.length);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const COMPLETE_RETRIES = 6;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The API refuses with these when storage has not shown the finished object yet. */
async function completeWithRetry(id: string, signal?: AbortSignal): Promise<UploadResult> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return (await patiently(() => api.completeUpload(id), signal)).result;
    } catch (err) {
      const notYet = err instanceof ApiClientError && (err.code === "UPLOAD_NOT_FINALIZED" || err.code === "UPLOAD_COMPLETING");
      if (!notYet || attempt >= COMPLETE_RETRIES) throw err;
      await sleep(1_000 * (attempt + 1));
    }
  }
}

/** `null` when the person chose not to upload the file. */
export async function uploadFile(options: UploadFileOptions): Promise<UploadResult | null> {
  const { file, onProgress, signal } = options;
  let { target } = options;
  const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
  const partialHash = await partialHashOf(file);
  const bodyFor = (to: UploadTarget) =>
    ({
      ...to,
      fileName: file.name,
      size: file.size,
      mime: file.type,
      ...(partialHash ? { partialHash } : {}),
    }) as CreateUploadInput;
  let session: UploadSession = await patiently(() => api.createUpload(bodyFor(target), idempotencyKey), signal);

  const suggestion = session.duplicateSuggestion;
  if (suggestion && options.onDuplicate) {
    const choice = await options.onDuplicate(suggestion);
    if (choice !== "separate") await api.abortUpload(session.id);
    if (choice === "cancel") return null;
    if (choice === "new_version" && target.intent === "new_deliverable") {
      const { projectId, isClientVisible } = target;
      target = { intent: "new_version", projectId, targetDeliverableId: suggestion.deliverableId, isClientVisible };
      // A different request, so a key of its own.
      const versionKey = crypto.randomUUID();
      session = await patiently(() => api.createUpload(bodyFor(target), versionKey), signal);
    }
  }

  const uppy = new Uppy({ autoProceed: false, allowMultipleUploadBatches: false });
  let started = false;
  const cancel = () => uppy.cancelAll();
  signal?.addEventListener("abort", cancel);
  try {
    // Cancelled while the session was made: the listener above came too late for it.
    signal?.throwIfAborted();
    uppy.use(AwsS3, {
      shouldUseMultipart: () => true,
      getChunkSize: () => session.partSizeBytes,
      generateObjectKey: () => session.objectKey,
      async signRequest(request: SignUploadRequest) {
        // The first request that carries a multipart id tells the API about it, once.
        if (request.uploadId && !started) {
          const { uploadId: startedId } = request;
          await patiently(() => api.markUploadStarted(session.id, startedId), signal);
          started = true;
        }
        const { method, key, contentType, uploadId, partNumber } = request;
        const toSign = {
          method,
          key,
          ...(contentType ? { contentType } : {}),
          ...(uploadId ? { uploadId } : {}),
          ...(partNumber ? { partNumber } : {}),
        };
        return patiently(() => api.signUpload(session.id, toSign), signal);
      },
    });
    uppy.on("progress", (percent) => onProgress?.(percent));
    uppy.addFile({ name: file.name, type: file.type || "application/octet-stream", data: file });

    const outcome = await uppy.upload();
    if (signal?.aborted) throw new DOMException("Upload cancelled.", "AbortError");
    const failure = outcome?.failed?.[0];
    if (failure) throw new Error(failure.error ?? "Upload failed.");
    return await completeWithRetry(session.id, signal);
  } catch (err) {
    // Frees the reserved quota now; the janitor would do it within the day.
    await api.abortUpload(session.id).catch(() => undefined);
    throw err;
  } finally {
    signal?.removeEventListener("abort", cancel);
    uppy.destroy();
  }
}
