/**
 * In-memory `StorageClient` for tests. Objects and multipart uploads live in maps
 * the test can read and bend (`finalize`, `tamper`); every call is recorded.
 */
import { objectKeyOfAddress } from "./keys.js";
import type { MultipartSignInput, ObjectStat, StorageClient, StoredPart } from "./client.js";

type FakeObject = ObjectStat & { body?: string; lastModified?: Date | undefined };
type FakeMultipart = { key: string; parts: Map<number, StoredPart>; initiated?: Date | undefined };

export interface FakeStorage extends StorageClient {
  readonly objects: Map<string, FakeObject>;
  readonly multiparts: Map<string, FakeMultipart>;
  readonly deleted: string[];
  readonly aborted: Array<{ key: string; uploadId: string }>;
  readonly signed: MultipartSignInput[];
  /** Simulates Uppy finishing the multipart upload: the object now exists. */
  finalize(key: string, over?: Partial<FakeObject>): void;
  /** Starts a multipart upload the way Uppy's CreateMultipartUpload would; `null` for a storage that does not say when. */
  startMultipart(key: string, uploadId?: string, initiated?: Date | null): string;
}

export function createFakeStorage(): FakeStorage {
  const objects = new Map<string, FakeObject>();
  const multiparts = new Map<string, FakeMultipart>();
  const deleted: string[] = [];
  const aborted: Array<{ key: string; uploadId: string }> = [];
  const signed: MultipartSignInput[] = [];
  let seq = 0;
  const unsupported = (name: string) => () => {
    throw new Error(`fake storage: ${name} is not implemented`);
  };

  const fake: FakeStorage = {
    bucket: "test",
    objects,
    multiparts,
    deleted,
    aborted,
    signed,
    finalize(key, over = {}) {
      objects.set(key, { contentLength: 0, contentType: "video/mp4", eTag: '"etag"', lastModified: new Date(), ...over });
    },
    startMultipart(key, uploadId = `mpu-${++seq}`, initiated = new Date()) {
      multiparts.set(uploadId, { key, parts: new Map(), initiated: initiated ?? undefined });
      return uploadId;
    },
    async presignMultipartRequest(input) {
      signed.push(input);
      const q = new URLSearchParams({ key: input.key, method: input.method });
      if (input.uploadId) q.set("uploadId", input.uploadId);
      if (input.partNumber !== undefined) q.set("partNumber", String(input.partNumber));
      const headers = input.method === "POST" && !input.uploadId ? { "Content-Type": input.contentType ?? "application/octet-stream" } : undefined;
      return { url: `https://storage.test/sign?${q.toString()}`, ...(headers ? { headers } : {}) };
    },
    async listParts(key, uploadId) {
      const mp = multiparts.get(uploadId);
      if (!mp || mp.key !== key) {
        const err = new Error("NoSuchUpload");
        err.name = "NoSuchUpload";
        throw err;
      }
      return [...mp.parts.values()].sort((a, b) => a.partNumber - b.partNumber);
    },
    objectKeyOfAddress: (address) => objectKeyOfAddress(address, { endpoint: "https://storage.test", bucket: "test" }),
    async statObject(key) {
      return objects.get(key) ?? null;
    },
    async listMultipartUploads(prefix) {
      return [...multiparts].filter(([, v]) => v.key.startsWith(prefix)).map(([uploadId, v]) => ({ key: v.key, uploadId, initiated: v.initiated }));
    },
    async createMultipartUpload(key) {
      return { uploadId: fake.startMultipart(key) };
    },
    async abortMultipartUpload(key, uploadId) {
      aborted.push({ key, uploadId });
      multiparts.delete(uploadId);
    },
    async deleteObjects(keys) {
      for (const key of keys) {
        deleted.push(key);
        objects.delete(key);
      }
    },
    async headObject(key) {
      const o = objects.get(key);
      if (!o) throw new Error("NotFound");
      return { contentLength: o.contentLength };
    },
    async presignGetObject(key, _ttl, as) {
      const how = typeof as === "object" ? `&inline=${encodeURIComponent(as.inlineAs)}` : as ? `&name=${encodeURIComponent(as)}` : "";
      return `https://storage.test/get?key=${encodeURIComponent(key)}${how}`;
    },
    async presignPutObject(key, contentType, contentLength) {
      return `https://storage.test/put?key=${encodeURIComponent(key)}&type=${encodeURIComponent(contentType)}&length=${contentLength}`;
    },
    async getObjectText(key) {
      return objects.get(key)?.body ?? "";
    },
    async putObjectBuffer(key, body, contentType) {
      objects.set(key, { contentLength: Buffer.byteLength(body), contentType, eTag: null, body: body.toString() });
    },
    async *listObjects(prefix) {
      for (const [key, o] of objects) if (key.startsWith(prefix)) yield { key, sizeBytes: o.contentLength, lastModified: o.lastModified };
    },
    async ensureBucketCors() {},
    async ensureAbortIncompleteMultipart() {
      return true;
    },
    presignUploadPart: unsupported("presignUploadPart") as never,
    completeMultipartUpload: unsupported("completeMultipartUpload") as never,
    getObjectToFile: unsupported("getObjectToFile") as never,
    putObjectFromFile: unsupported("putObjectFromFile") as never,
  };
  return fake;
}
