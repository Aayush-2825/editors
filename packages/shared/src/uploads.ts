/**
 * Upload sessions (ARCHITECTURE §8 F2): contracts, limits and the file-name and
 * media-type rules shared by the API, the worker and the web app.
 */
import { z } from "zod";
import { MAX_VIDEO_UPLOAD_BYTES } from "./videos.js";
import { PROJECT_FILE_KINDS, UPLOAD_SESSION_INTENTS } from "./review.js";

/** A session and its reservation live this long (the signed URLs live much shorter). */
export const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
/** Each presigned URL is good for about 10 minutes. */
export const UPLOAD_SIGNED_URL_TTL_SECONDS = 600;
/** A `completing` claim older than this may be taken over by a retry. */
export const UPLOAD_COMPLETING_STALE_MS = 60 * 1000;
export const MAX_OPEN_UPLOADS_PER_USER = 10;
export const MIN_UPLOAD_PART_BYTES = 32 * 1024 * 1024;
export const MAX_UPLOAD_PARTS = 10_000;

export function uploadPartSizeBytes(sizeBytes: number): number {
  const mib = 1024 * 1024;
  const needed = Math.ceil(sizeBytes / MAX_UPLOAD_PARTS / mib) * mib;
  return Math.max(MIN_UPLOAD_PART_BYTES, needed);
}

export function uploadTotalParts(sizeBytes: number): number {
  return Math.max(1, Math.ceil(sizeBytes / uploadPartSizeBytes(sizeBytes)));
}

/** Video containers a deliverable version may hold (§9.3), with the canonical type of each. */
export const VIDEO_CONTENT_TYPES: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  mxf: "application/mxf",
  mkv: "video/x-matroska",
  webm: "video/webm",
  avi: "video/x-msvideo",
  mts: "video/mp2t",
  m2ts: "video/mp2t",
};

/** Pictures a project file gets a preview of. */
const PICTURE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp"]);

/** Judged by name, to know whether to ask; the worker looks at what the file is. */
export function mayHavePreview(fileName: string): boolean {
  const ext = fileExtension(fileName);
  return PICTURE_EXTENSIONS.has(ext) || Object.hasOwn(VIDEO_CONTENT_TYPES, ext);
}

const GENERIC_TYPES = new Set(["", "application/octet-stream"]);

/** Never longer than this, never a path, never a control character. */
export const MAX_FILE_NAME_LENGTH = 200;

export function sanitizeFileName(raw: string): string {
  let name = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "")
    // Lone UTF-16 surrogates cannot be encoded (encodeURIComponent throws).
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replace(/[\\/]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  if (name.length > MAX_FILE_NAME_LENGTH) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : "";
    // By code point, so a pair that straddles the limit is dropped whole.
    const budget = MAX_FILE_NAME_LENGTH - ext.length;
    let base = "";
    for (const char of name.slice(0, name.length - ext.length)) {
      if (base.length + char.length > budget) break;
      base += char;
    }
    name = base + ext;
  }
  return name.length > 0 ? name : "file";
}

export function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
}

/**
 * The type the object is created with. Video intents accept only the allowlisted
 * extensions, and the client's type must be generic, the canonical one or any
 * `video/*`. Project files take the canonical type of a known extension, else
 * `application/octet-stream`. Returns null when refused.
 */
export function canonicalContentType(
  intent: (typeof UPLOAD_SESSION_INTENTS)[number],
  fileName: string,
  clientType: string,
): string | null {
  const ext = fileExtension(fileName);
  const claimed = clientType.trim().toLowerCase();
  if (intent === "project_file") return VIDEO_CONTENT_TYPES[ext] ?? "application/octet-stream";
  const canonical = VIDEO_CONTENT_TYPES[ext];
  if (!canonical) return null;
  if (GENERIC_TYPES.has(claimed) || claimed === canonical || claimed.startsWith("video/")) return canonical;
  return null;
}

export const uploadIntentSchema = z.enum(UPLOAD_SESSION_INTENTS);

const common = {
  projectId: z.string().trim().min(1),
  fileName: z.string().min(1).max(1000),
  size: z.number().int().positive().max(MAX_VIDEO_UPLOAD_BYTES),
  mime: z.string().trim().max(120).default(""),
  /** Stored, never trusted. */
  partialHash: z.string().regex(/^[0-9a-f]{16,128}$/i).optional(),
};

export const createUploadSchema = z.discriminatedUnion("intent", [
  z.strictObject({
    ...common,
    intent: z.literal("new_version"),
    targetDeliverableId: z.string().trim().min(1),
    isClientVisible: z.boolean().default(false),
  }),
  z.strictObject({
    ...common,
    intent: z.literal("new_deliverable"),
    newDeliverableName: z.string().trim().min(1).max(200),
    taskId: z.string().trim().min(1).nullable().optional(),
    folderName: z.string().trim().max(120).nullable().optional(),
    isClientVisible: z.boolean().default(false),
  }),
  z.strictObject({
    ...common,
    intent: z.literal("project_file"),
    taskId: z.string().trim().min(1).nullable().optional(),
    projectFileKind: z.enum(PROJECT_FILE_KINDS).default("other"),
    /** Where in the raw tree; null or absent is its root. */
    rawFolderId: z.string().trim().min(1).nullable().optional(),
  }),
]);
export type CreateUploadInput = z.infer<typeof createUploadSchema>;

export const SIGN_METHODS = ["GET", "PUT", "POST", "DELETE"] as const;
export const signUploadRequestSchema = z.strictObject({
  method: z.enum(SIGN_METHODS),
  key: z.string().min(1).max(1024),
  contentType: z.string().max(200).optional(),
  uploadId: z.string().min(1).max(1024).optional(),
  partNumber: z.number().int().min(1).max(MAX_UPLOAD_PARTS).optional(),
  expiresIn: z.number().optional(),
});
export type SignUploadRequest = z.infer<typeof signUploadRequestSchema>;

export const startedUploadSchema = z.strictObject({ uploadId: z.string().min(1).max(1024) });
export const completeUploadSchema = z.strictObject({});

/** D11: the existing deliverable a new upload probably belongs to. Suggested, never merged. */
export interface DuplicateSuggestion {
  deliverableId: string;
  name: string;
  nextVersionNumber: number;
  match: "name" | "content";
  /** The version holding the same file, for a content match. */
  matchedVersionNumber: number | null;
}

export interface UploadResult {
  kind: "version" | "project_file";
  versionId?: string;
  deliverableId?: string;
  versionNumber?: number;
  projectFileId?: string;
  /** Its folder was deleted during the upload: the file is at the raw root. */
  relocated?: true;
}

/** `filename*` form (RFC 8187) next to an ASCII fallback, so a file name can never inject a header. */
export function contentDisposition(fileName: string): string {
  const safe = sanitizeFileName(fileName);
  const ascii = safe.replace(/[^\x20-\x7e]/g, "_").replace(/["\\;%]/g, "_");
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
