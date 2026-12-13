import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  paginateListObjectsV2,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

export interface CompletedPartInput {
  partNumber: number;
  eTag: string;
}

export interface StoredObjectSummary {
  key: string;
  sizeBytes: number;
}

export interface StorageClient {
  readonly bucket: string;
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
  presignGetObject(
    objectKey: string,
    expiresInSeconds?: number,
    downloadFileName?: string,
  ): Promise<string>;
  getObjectText(objectKey: string): Promise<string>;
  getObjectToFile(objectKey: string, destPath: string): Promise<void>;
  putObjectFromFile(
    objectKey: string,
    filePath: string,
    contentType: string,
  ): Promise<void>;
  putObjectBuffer(
    objectKey: string,
    body: Buffer | string,
    contentType: string,
  ): Promise<void>;
  headObject(objectKey: string): Promise<{ contentLength: number }>;
  deleteObjects(keys: readonly string[]): Promise<void>;
  /** Lists every object under `prefix`, following continuation tokens. */
  listObjects(prefix: string): AsyncIterable<StoredObjectSummary>;
  ensureBucketCors(allowedOrigins: readonly string[]): Promise<void>;
}

/**
 * Returns a quantized TTL (minimum 60s) so Redis-cached HLS playlists
 * share identical presigned segment URLs within a time window.
 */
export function getQuantizedPresignTtl(
  baseTtlSeconds = 900,
  windowSeconds = 300,
): number {
  const nowSec = Math.floor(Date.now() / 1000);
  const nextBoundary = (Math.floor(nowSec / windowSeconds) + 1) * windowSeconds;
  const remainingInWindow = Math.max(60, nextBoundary - nowSec);
  return Math.min(900, baseTtlSeconds + remainingInWindow);
}

export function createStorageClient(config: StorageConfig): StorageClient {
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
      expiresInSeconds = 900,
      downloadFileName,
    ) {
      return getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: objectKey,
          ...(downloadFileName
            ? {
                ResponseContentDisposition: `attachment; filename="${downloadFileName.replace(/"/g, "")}"`,
              }
            : {}),
        }),
        { expiresIn: Math.min(900, Math.max(60, expiresInSeconds)) },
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

    async putObjectFromFile(objectKey, filePath, contentType) {
      await s3.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: objectKey,
          Body: createReadStream(filePath),
          ContentType: contentType,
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
      if (keys.length === 0) return;
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: config.bucket,
          Delete: {
            Objects: keys.map((Key) => ({ Key })),
          },
        }),
      );
    },

    async *listObjects(prefix) {
      for await (const page of paginateListObjectsV2(
        { client: s3 },
        { Bucket: config.bucket, Prefix: prefix },
      )) {
        for (const item of page.Contents ?? []) {
          if (item.Key) {
            yield { key: item.Key, sizeBytes: item.Size ?? 0 };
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
                AllowedMethods: ["GET", "HEAD", "PUT"],
                AllowedOrigins: [...allowedOrigins],
                ExposeHeaders: ["ETag"],
                MaxAgeSeconds: 3600,
              },
            ],
          },
        }),
      );
    },
  };
}
