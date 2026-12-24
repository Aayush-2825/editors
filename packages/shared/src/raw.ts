/** Tree B: the raw footage and assets of one project (FOLDERS-V2-AND-HIERARCHY-PLAN §7–§11). */
import { z } from "zod";
import { id, text } from "./input.js";
import { pageQuerySchema } from "./pagination.js";
import { PROJECT_FILE_KINDS, type ProjectFileKind, type ProjectFileMediaStatus } from "./review.js";
import { expectedRowVersionSchema } from "./statuses.js";
import { MAX_FILE_NAME_LENGTH, sanitizeFileName } from "./uploads.js";

/** Live folders. */
export const RAW_FOLDER_LIMITS = { depth: 8, perParent: 500, perProject: 2000 } as const;
/** Folders of one answer of `GET /raw`. */
export const RAW_FOLDERS_SHOWN = 500;
export const RAW_BATCH_LIMIT = 100;
/** Files of one page of `GET /raw/manifest`. */
export const RAW_MANIFEST_LIMIT = 500;
/** Files of one `POST /raw/files/download-links`. */
export const RAW_LINKS_LIMIT = 200;
export const RAW_LINK_TTL_SECONDS = 300;

export const rawListQuerySchema = pageQuerySchema.extend({
  /** Left out: the raw root or, for someone with only a task here, what is assigned to them. */
  folderId: id.optional(),
  /** Whose: `me`, a member id, or `none`. Finds the topmost items at any depth below. */
  owner: id.optional(),
  /** Of the files; folders stay, so that one can go on into them. */
  kind: z.enum(PROJECT_FILE_KINDS).optional(),
  /** Of the files. Folders are always by name. */
  sort: z.enum(["created_desc", "name_asc"]).default("created_desc"),
  /** In names, at any depth below. */
  search: text(120).optional(),
});

const folderName = text(120);

export const createRawFolderSchema = z.object({ parentId: id.nullable().optional(), name: folderName });
export const renameRawFolderSchema = z.object({ name: folderName, expectedRowVersion: expectedRowVersionSchema });
/** `parentId` null is the raw root. */
export const moveRawFolderSchema = z.object({ parentId: id.nullable(), expectedRowVersion: expectedRowVersionSchema });
export const deleteRawQuerySchema = z.object({ expectedRowVersion: z.coerce.number().pipe(expectedRowVersionSchema) });

/** The name is cleaned the way the name of an upload is. */
export const renameRawFileSchema = z.object({
  name: text(MAX_FILE_NAME_LENGTH).transform(sanitizeFileName),
  expectedRowVersion: expectedRowVersionSchema,
});

const distinct = (keys: string[]) => new Set(keys).size === keys.length;

/** All of them or none. `folderId` null is the raw root. */
export const moveRawFilesSchema = z.object({
  files: z
    .array(z.object({ id, expectedRowVersion: expectedRowVersionSchema }))
    .min(1)
    .max(RAW_BATCH_LIMIT)
    .refine((files) => distinct(files.map((file) => file.id)), { message: "Name each file once." }),
  folderId: id.nullable(),
});

const members = z.array(id).max(50).refine(distinct, { message: "Name each person once." }).default([]);

export const assignRawSchema = z
  .object({
    targets: z
      .array(z.object({ kind: z.enum(["folder", "file"]), id }))
      .min(1)
      .max(RAW_BATCH_LIMIT)
      .refine((targets) => distinct(targets.map((target) => `${target.kind}:${target.id}`)), { message: "Name each item once." }),
    /** `workspace_members.id`. */
    add: members,
    remove: members,
  })
  .refine((body) => body.add.length + body.remove.length > 0, { message: "Name someone to add or remove.", path: ["add"] })
  .refine((body) => !body.add.some((memberId) => body.remove.includes(memberId)), {
    message: "Nobody can be both added and removed.",
    path: ["remove"],
  });

export const rawManifestQuerySchema = pageQuerySchema.extend({
  /** Left out: the raw root or, for someone with only a task here, what is assigned to them. */
  folderId: id.optional(),
  limit: z.coerce.number().int().min(1).max(RAW_MANIFEST_LIMIT).default(RAW_MANIFEST_LIMIT),
});

/** Each file is judged on its own: one that is refused does not refuse the others. */
export const rawLinksSchema = z.object({
  fileIds: z.array(id).min(1).max(RAW_LINKS_LIMIT).refine(distinct, { message: "Name each file once." }),
});

export const rawAssigneesQuerySchema = z.object({ q: text(120).optional() });

export interface RawManifestFile {
  id: string;
  /**
   * From below the folder asked for, `/` between parts, each part safe as a name on
   * disk. Two files may share one: names are not unique, so whoever writes them
   * keeps them apart.
   */
  path: string;
  sizeBytes: number;
}

export interface RawManifest {
  files: RawManifestFile[];
  nextCursor: string | null;
}

/**
 * `not_found` is every file the caller may not have, whether or not there is one.
 * `unavailable` is one they may have, whose original cannot be handed out.
 */
export type RawLinkDenial = "not_found" | "unavailable";
/** The link is a credential: whoever holds it has the file. Never log or store it. */
export type RawLink = { id: string; fileName: string; url: string } | { id: string; denied: RawLinkDenial };

export interface RawLinks {
  /** In the order asked. */
  files: RawLink[];
  expiresInSeconds: number;
}

/** Never an email. */
export interface RawOwner {
  memberId: string;
  name: string;
  role: string;
}

interface RawItem<Perm> {
  id: string;
  name: string;
  /** Of the nearest level that names someone (§8). Someone with only a task here sees themselves alone. */
  owners: RawOwner[];
  /** Owners not named to this caller. */
  othersCount: number;
  /** The folder the owners come from; null when they are the item's own, or not to be told. */
  ownersFrom: { id: string; name: string } | null;
  rowVersion: number;
  _perm: Perm;
}

export interface RawFolderItem<Perm = unknown> extends RawItem<Perm> {
  /** Everything below, at any depth. */
  counts: { folders: number; files: number };
}

export interface RawFileItem<Perm = unknown> extends RawItem<Perm> {
  kind: ProjectFileKind;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date;
  /** Came with a task. */
  isTaskFile: boolean;
  /** `none`: no preview was ever asked for. */
  media: { status: ProjectFileMediaStatus | "none"; posterUrl: string | null; durationMs: number | null };
}
