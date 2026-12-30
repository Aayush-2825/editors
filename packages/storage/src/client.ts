import { contentDisposition } from "@repo/shared";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetBucketLifecycleConfigurationCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
  PutBucketCorsCommand,
  PutBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  paginateListObjectsV2,
  type LifecycleRule,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { isWorkspaceObjectKey, objectKeyOfAddress } from "./keys.js";

export interface StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  timeouts?: { readonly connectMs: number; readonly idleMs: number };
  /** How often a request is sent before it fails; the SDK's default is 3. */
  maxAttempts?: number;
}

export interface CompletedPartInput {
  partNumber: number;
  eTag: string;
}

export interface StoredObjectSummary {
  key: string;
  sizeBytes: number;
  /** When it was stored, if storage says so. */
  lastModified?: Date | undefined;
}

export interface OpenMultipart {
  key: string;
  uploadId: string;
  /** When it began, if storage says so. */
  initiated?: Date | undefined;
}

export interface StoredPart {
  partNumber: number;
  sizeBytes: number;
  eTag: string;
}

export interface ObjectStat {
  contentLength: number;
  contentType: string | null;
  eTag: string | null;
}

/** One S3 multipart operation Uppy 6 asks to have signed (`signRequest`). */
export interface MultipartSignInput {
  method: "GET" | "PUT" | "POST" | "DELETE";
  key: string;
  uploadId?: string;
  partNumber?: number;
  /** Bound into the signature of CreateMultipartUpload. */
  contentType?: string;
  expiresInSeconds: number;
}

/** Has storage answer with this type, whatever the object is stored as, to be shown in place. */
export interface InlineAs {
  inlineAs: string;
}

export interface StorageClient {
  readonly bucket: string;
  /** Presigns CreateMultipartUpload, UploadPart, ListParts, CompleteMultipartUpload or AbortMultipartUpload; null for any other shape. */
  presignMultipartRequest(
    input: MultipartSignInput,
  ): Promise<{ url: string; headers?: Record<string, string> } | null>;
  listParts(objectKey: string, uploadId: string): Promise<StoredPart[]>;
  /** Null when the object does not exist. */
  statObject(objectKey: string): Promise<ObjectStat | null>;
  /** The key an address names in this bucket; `null` for a link to anywhere else. */
  objectKeyOfAddress(address: string): string | null;
  /** Open multipart uploads whose key starts with `prefix`. */
  listMultipartUploads(prefix: string): Promise<OpenMultipart[]>;
  createMultipartUpload(
    objectKey: string,
    contentType: string,
  ): Promise<{ uploadId: string }>;
  presignUploadPart(
    objectKey: string,
    uploadId: string,
    partNumber: number,
    expiresInSeconds?: number,
  ): Promise<string>;
  completeMultipartUpload(
    objectKey: string,
    uploadId: string,
    parts: readonly CompletedPartInput[],
  ): Promise<{ eTag: string | null }>;
  abortMultipartUpload(objectKey: string, uploadId: string): Promise<void>;
  /**
   * `life`: seconds from now, or a window shared with other requests (`getQuantizedPresignTtl`).
   * `as`: a file name to download it under, or the type to show it in place as.
   */
  presignGetObject(
    objectKey: string,
    life?: number | PresignWindow,
    as?: string | InlineAs,
  ): Promise<string>;
  getObjectText(objectKey: string): Promise<string>;
  getObjectToFile(objectKey: string, destPath: string): Promise<void>;
  putObjectFromFile(
    objectKey: string,
    filePath: string,
    contentType: string,
    cacheControl?: string,
  ): Promise<void>;
  putObjectBuffer(
    objectKey: string,
    body: Buffer | string,
    contentType: string,
  ): Promise<void>;
  /** One PUT of exactly this many bytes of this type, good for 15 minutes. */
  presignPutObject(objectKey: string, contentType: string, contentLength: number): Promise<string>;
  headObject(objectKey: string): Promise<{ contentLength: number }>;
  deleteObjects(keys: readonly string[]): Promise<void>;
  /** Lists every object under `prefix`, following continuation tokens. */
  listObjects(prefix: string): AsyncIterable<StoredObjectSummary>;
  ensureBucketCors(allowedOrigins: readonly string[]): Promise<void>;
  /**
   * Has the bucket itself drop uploads left open for `days` (longer than an upload session, which is
   * one day). Its other rules stay. True when it had to be set, false when it was there.
   */
  ensureAbortIncompleteMultipart(days?: number): Promise<boolean>;
}

const ABORT_RULE_ID = "abort-incomplete-multipart";

/** A signature that counts from `signingDate`, not from the moment of the request. */
export interface PresignWindow {
  readonly signingDate: Date;
  readonly expiresIn: number;
}

/** The longest an address may live (§9.4). */
const MAX_PRESIGN_SECONDS = 900;
/** Requests this close together get the same address. */
const PRESIGN_WINDOW_SECONDS = 300;

/**
 * Signs as if at the start of the current five minutes, so every address of one object in them is the
 * same to the byte and a browser finds it in its cache. What is left of its life is 10 to 15 minutes.
 * Not for a link whose handing out is written down: that one lives from the request.
 */
export function getQuantizedPresignTtl(now = Date.now()): PresignWindow {
  const windowMs = PRESIGN_WINDOW_SECONDS * 1000;
  return { signingDate: new Date(Math.floor(now / windowMs) * windowMs), expiresIn: MAX_PRESIGN_SECONDS };
}

/** How long to wait for a connection, and for a next byte on one that has gone quiet. */
const TIMEOUTS = { connectMs: 5_000, idleMs: 60_000 };

export function createStorageClient(config: StorageConfig): StorageClient {
  const timeouts = config.timeouts ?? TIMEOUTS;
  const s3 = new S3Client({
    endpoint: config.endpoint,
    region: config.region || "auto",
    forcePathStyle: config.forcePathStyle ?? true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    maxAttempts: config.maxAttempts,
    // Idle time, not the time of the whole request: a large original takes minutes and is fine.
    requestHandler: { connectionTimeout: timeouts.connectMs, socketTimeout: timeouts.idleMs },
  });

  return {
    bucket: config.bucket,

    async createMultipartUpload(objectKey, contentType) {
      const sendCreate = () =>
        s3.send(
          new CreateMultipartUploadCommand({
            Bucket: config.bucket,
            Key: objectKey,
            ContentType: contentType,
          }),
        );

      let res;
      try {
        res = await sendCreate();
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (name === "NoSuchBucket") {
          try {
            await s3.send(new HeadBucketCommand({ Bucket: config.bucket }));
          } catch {
            await s3.send(new CreateBucketCommand({ Bucket: config.bucket }));
          }
          res = await sendCreate();
        } else {
          throw err;
        }
      }

      if (!res.UploadId) {
        throw new Error("S3 did not return an UploadId.");
      }
      return { uploadId: res.UploadId };
    },

    async presignMultipartRequest(input) {
      const { method, key, uploadId, partNumber, contentType } = input;
      const expiresIn = Math.min(900, Math.max(60, input.expiresInSeconds));
      if (method === "POST" && uploadId === undefined && partNumber === undefined) {
        const type = contentType ?? "application/octet-stream";
        const url = await getSignedUrl(
          s3,
          new CreateMultipartUploadCommand({ Bucket: config.bucket, Key: key, ContentType: type }),
          { expiresIn, signableHeaders: new Set(["content-type"]) },
        );
        return { url, headers: { "Content-Type": type } };
      }
      if (!uploadId) return null;
      if (method === "PUT" && partNumber !== undefined) {
        // S3 allows part numbers 1 to 10000; anything else is not a part.
        if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) return null;
        const url = await getSignedUrl(
          s3,
          new UploadPartCommand({ Bucket: config.bucket, Key: key, UploadId: uploadId, PartNumber: partNumber }),
          { expiresIn },
        );
        return { url };
      }
      if (partNumber !== undefined) return null;
      if (method === "GET") {
        return {
          url: await getSignedUrl(
            s3,
            new ListPartsCommand({ Bucket: config.bucket, Key: key, UploadId: uploadId }),
            { expiresIn },
          ),
        };
      }
      if (method === "POST") {
        return {
          url: await getSignedUrl(
            s3,
            new CompleteMultipartUploadCommand({ Bucket: config.bucket, Key: key, UploadId: uploadId }),
            { expiresIn },
          ),
        };
      }
      if (method === "DELETE") {
        return {
          url: await getSignedUrl(
            s3,
            new AbortMultipartUploadCommand({ Bucket: config.bucket, Key: key, UploadId: uploadId }),
            { expiresIn },
          ),
        };
      }
      return null;
    },

    async listParts(objectKey, uploadId) {
      const parts: StoredPart[] = [];
      let marker: string | undefined;
      for (;;) {
        const res = await s3.send(
          new ListPartsCommand({
            Bucket: config.bucket,
            Key: objectKey,
            UploadId: uploadId,
            PartNumberMarker: marker,
          }),
        );
        for (const part of res.Parts ?? []) {
          if (part.PartNumber !== undefined && part.ETag) {
            parts.push({ partNumber: part.PartNumber, sizeBytes: part.Size ?? 0, eTag: part.ETag });
          }
        }
        if (!res.IsTruncated || !res.NextPartNumberMarker) break;
        marker = res.NextPartNumberMarker;
      }
      return parts;
    },

    objectKeyOfAddress: (address) => objectKeyOfAddress(address, config),

    async statObject(objectKey) {
      try {
        const res = await s3.send(new HeadObjectCommand({ Bucket: config.bucket, Key: objectKey }));
        return {
          contentLength: res.ContentLength ?? 0,
          contentType: res.ContentType ?? null,
          eTag: res.ETag ?? null,
        };
      } catch (err) {
        const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
        if (e.name === "NotFound" || e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404) return null;
        throw err;
      }
    },

    async listMultipartUploads(prefix) {
      const found: OpenMultipart[] = [];
      let keyMarker: string | undefined;
      let uploadIdMarker: string | undefined;
      for (;;) {
        const res = await s3.send(
          new ListMultipartUploadsCommand({
            Bucket: config.bucket,
            Prefix: prefix,
            KeyMarker: keyMarker,
            UploadIdMarker: uploadIdMarker,
          }),
        );
        for (const upload of res.Uploads ?? []) {
          if (upload.Key && upload.UploadId) found.push({ key: upload.Key, uploadId: upload.UploadId, initiated: upload.Initiated });
        }
        if (!res.IsTruncated) break;
        keyMarker = res.NextKeyMarker;
        uploadIdMarker = res.NextUploadIdMarker;
      }
      return found;
    },

    async presignUploadPart(
      objectKey,
      uploadId,
      partNumber,
      expiresInSeconds = 900,
    ) {
      return getSignedUrl(
        s3,
        new UploadPartCommand({
          Bucket: config.bucket,
          Key: objectKey,
          UploadId: uploadId,
          PartNumber: partNumber,
        }),
        { expiresIn: Math.min(900, Math.max(60, expiresInSeconds)) },
      );
    },

    async completeMultipartUpload(objectKey, uploadId, parts) {
      const sorted = [...parts]
        .sort((a, b) => a.partNumber - b.partNumber)
        .map((p) => ({
          PartNumber: p.partNumber,
          ETag: p.eTag,
        }));
      const res = await s3.send(
        new CompleteMultipartUploadCommand({
          Bucket: config.bucket,
          Key: objectKey,
          UploadId: uploadId,
          MultipartUpload: { Parts: sorted },
        }),
      );
      return { eTag: res.ETag ?? null };
    },

    async abortMultipartUpload(objectKey, uploadId) {
      await s3.send(
        new AbortMultipartUploadCommand({
          Bucket: config.bucket,
          Key: objectKey,
          UploadId: uploadId,
        }),
      );
    },

    async presignGetObject(
      objectKey,
      life = MAX_PRESIGN_SECONDS,
      as,
    ) {
      return getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: objectKey,
          ...(typeof as === "object"
            ? { ResponseContentDisposition: "inline", ResponseContentType: as.inlineAs }
            : as
              ? { ResponseContentDisposition: contentDisposition(as) }
              : {}),
        }),
        typeof life === "number"
          ? { expiresIn: Math.min(MAX_PRESIGN_SECONDS, Math.max(60, life)) }
          : { expiresIn: Math.min(MAX_PRESIGN_SECONDS, life.expiresIn), signingDate: life.signingDate },
      );
    },

    async presignPutObject(objectKey, contentType, contentLength) {
      return getSignedUrl(
        s3,
        new PutObjectCommand({ Bucket: config.bucket, Key: objectKey, ContentType: contentType, ContentLength: contentLength }),
        { expiresIn: MAX_PRESIGN_SECONDS, signableHeaders: new Set(["content-type", "content-length"]) },
      );
    },

    async getObjectText(objectKey) {
      const res = await s3.send(
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: objectKey,
        }),
      );
      if (!res.Body) {
        throw new Error(`Empty S3 body for ${objectKey}`);
      }
      return res.Body.transformToString("utf-8");
    },

    async getObjectToFile(objectKey, destPath) {
      const res = await s3.send(
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: objectKey,
        }),
      );
      if (!res.Body) {
        throw new Error(`Empty S3 body for ${objectKey}`);
      }
      await pipeline(res.Body as Readable, createWriteStream(destPath));
    },

    async putObjectFromFile(objectKey, filePath, contentType, cacheControl) {
      await s3.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: objectKey,
          Body: createReadStream(filePath),
          ContentType: contentType,
          CacheControl: cacheControl,
        }),
      );
    },

    async putObjectBuffer(objectKey, body, contentType) {
      await s3.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: objectKey,
          Body: body,
          ContentType: contentType,
        }),
      );
    },

    async headObject(objectKey) {
      const res = await s3.send(
        new HeadObjectCommand({
          Bucket: config.bucket,
          Key: objectKey,
        }),
      );
      return { contentLength: res.ContentLength ?? 0 };
    },

    async deleteObjects(keys) {
      // S3 takes 1000 keys a call, and answers 200 while naming the ones it could not delete.
      for (let from = 0; from < keys.length; from += 1000) {
        const { Errors } = await s3.send(
          new DeleteObjectsCommand({
            Bucket: config.bucket,
            Delete: {
              Objects: keys.slice(from, from + 1000).map((Key) => ({ Key })),
            },
          }),
        );
        if (Errors?.length) throw new Error(`could not delete ${Errors.length} objects: ${Errors[0]!.Code ?? "unknown"}`);
      }
    },

    async *listObjects(prefix) {
      for await (const page of paginateListObjectsV2(
        { client: s3 },
        { Bucket: config.bucket, Prefix: prefix },
      )) {
        for (const item of page.Contents ?? []) {
          if (item.Key) {
            yield { key: item.Key, sizeBytes: item.Size ?? 0, lastModified: item.LastModified };
          }
        }
      }
    },

    async ensureBucketCors(allowedOrigins) {
      await s3.send(
        new PutBucketCorsCommand({
          Bucket: config.bucket,
          CORSConfiguration: {
            CORSRules: [
              {
                AllowedHeaders: ["*"],
                // POST and DELETE: Uppy 6 `signRequest` runs Create/Complete/Abort from the browser.
                AllowedMethods: ["GET", "HEAD", "PUT", "POST", "DELETE"],
                AllowedOrigins: [...allowedOrigins],
                ExposeHeaders: ["ETag"],
                MaxAgeSeconds: 3600,
              },
            ],
          },
        }),
      );
    },

    async ensureAbortIncompleteMultipart(days = 2) {
      let rules: LifecycleRule[] = [];
      try {
        rules = (await s3.send(new GetBucketLifecycleConfigurationCommand({ Bucket: config.bucket }))).Rules ?? [];
      } catch (err) {
        // Only "there are none": the put below replaces them all, so any other answer must stop it.
        if ((err as { name?: string }).name !== "NoSuchLifecycleConfiguration") throw err;
      }
      const ours = rules.find((rule) => rule.ID === ABORT_RULE_ID);
      if (ours?.Status === "Enabled" && ours.AbortIncompleteMultipartUpload?.DaysAfterInitiation === days) return false;
      await s3.send(
        new PutBucketLifecycleConfigurationCommand({
          Bucket: config.bucket,
          LifecycleConfiguration: {
            Rules: [
              ...rules.filter((rule) => rule !== ours),
              { ID: ABORT_RULE_ID, Status: "Enabled", Filter: { Prefix: "" }, AbortIncompleteMultipartUpload: { DaysAfterInitiation: days } },
            ],
          },
        }),
      );
      return true;
    },
  };
}

/**
 * What a library item counts (BILLING-AUTOMATION-PLAN §2.3): the size storage
 * reports for an object under this workspace's own prefix, and 0 for a link or a
 * missing object. A size the browser declared is never money.
 */
export async function librarySize(storage: Pick<StorageClient, "objectKeyOfAddress" | "statObject">, workspaceId: string, address: string): Promise<number> {
  const key = storage.objectKeyOfAddress(address);
  if (!isWorkspaceObjectKey(key, workspaceId)) return 0;
  return (await storage.statObject(key))?.contentLength ?? 0;
}
