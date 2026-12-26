/**
 * `pnpm storage:purge-orphans` — deletes media objects that no database row
 * references (ARCHITECTURE §7.4 step "delete orphaned R2 objects").
 *
 * Dry run by default; `--apply` deletes, and `--lifecycle --apply` also has the
 * bucket drop unfinished uploads by itself from then on. An object younger than a
 * day is never deleted: an upload or an encode may be about to write its row.
 *
 * Understands both key layouts:
 *  - legacy (until A7): `workspaces/{ws}/originals/{asset}/v{n}/{file}` and
 *    `workspaces/{ws}/previews/{asset}/v{n}/...`
 *  - v1.3 (F2/§9.3): `workspaces/{ws}/uploads/{sessionId}/original` and
 *    `workspaces/{ws}/derived/{versionId or projectFileId}/{pipelineVersion}/...`
 */
import { pathToFileURL } from "node:url";
import {
  createDb,
  createRepository,
  projectFiles as projectFilesTable,
  uploadReservations,
  versions as versionsTable,
  type Database,
} from "@repo/db";
import { listWorkspaceIds } from "@repo/db/lookups";
import {
  buildPreviewPrefix,
  createStorageClient,
  type StorageClient,
  type StoredObjectSummary,
} from "@repo/storage";
import { loadApiEnv } from "../env.js";

export const MEDIA_ROOT_PREFIX = "workspaces/";
const HOUR_MS = 3_600_000;
/** An upload session lives a day; whatever is younger may still get its row. */
export const MIN_ORPHAN_AGE_MS = 24 * HOUR_MS;
/** A day more than the longest upload session. */
export const MIN_MULTIPART_AGE_MS = 48 * HOUR_MS;

export interface MediaReferences {
  /** Object keys referenced exactly (originals, in-flight uploads, playlists, posters, sprites). */
  exactKeys: ReadonlySet<string>;
  /** Prefixes whose whole subtree is referenced (legacy preview folders), without trailing slash. */
  prefixes: readonly string[];
  /** Versions and project files that exist; any `workspaces/{ws}/derived/{id}/...` object is referenced. */
  derivedIds: ReadonlySet<string>;
}

const DERIVED_KEY = /^workspaces\/[^/]+\/derived\/([^/]+)\//;

export function isReferenced(key: string, refs: MediaReferences): boolean {
  if (refs.exactKeys.has(key)) return true;
  const derived = DERIVED_KEY.exec(key);
  if (derived && refs.derivedIds.has(derived[1]!)) return true;
  return refs.prefixes.some((prefix) => key.startsWith(`${prefix}/`));
}

export function findOrphans(
  objects: readonly StoredObjectSummary[],
  refs: MediaReferences,
): StoredObjectSummary[] {
  return objects.filter((object) => !isReferenced(object.key, refs));
}

export interface VersionKeyRow {
  id: string;
  workspaceId: string;
  deliverableId: string;
  versionNumber: number;
  originalKey: string;
  hlsMasterKey: string | null;
  posterKey: string | null;
  vttSpriteKey: string | null;
}

export interface ProjectFileKeyRow {
  id: string;
  objectKey: string;
}

export function buildReferences(
  versions: readonly VersionKeyRow[],
  reservationKeys: readonly string[],
  projectFiles: readonly ProjectFileKeyRow[],
): MediaReferences {
  const exactKeys = new Set<string>([...reservationKeys, ...projectFiles.map((file) => file.objectKey)]);
  const prefixes = new Set<string>();
  for (const v of versions) {
    for (const key of [v.originalKey, v.hlsMasterKey, v.posterKey, v.vttSpriteKey]) {
      if (key) exactKeys.add(key);
    }
    prefixes.add(buildPreviewPrefix(v.workspaceId, v.deliverableId, v.versionNumber));
    if (v.hlsMasterKey?.includes("/")) {
      prefixes.add(v.hlsMasterKey.slice(0, v.hlsMasterKey.lastIndexOf("/")));
    }
  }
  return { exactKeys, prefixes: [...prefixes], derivedIds: new Set([...versions, ...projectFiles].map((row) => row.id)) };
}

export function assertPurgeTarget(input: {
  endpoint: string;
  bucket: string;
  confirmedBucket: string | null;
}): void {
  let host = "";
  try {
    host = new URL(input.endpoint).hostname.toLowerCase();
  } catch {
    throw new Error("S3_ENDPOINT is not a valid URL.");
  }
  const local = ["localhost", "127.0.0.1", "::1", "minio"].includes(host);
  if (!local && input.confirmedBucket !== input.bucket) {
    throw new Error(
      `S3_ENDPOINT (${host}) is not local MinIO. Re-run with --bucket=${input.bucket} to confirm the target bucket.`,
    );
  }
}

export async function collectObjects(
  storage: Pick<StorageClient, "listObjects">,
): Promise<StoredObjectSummary[]> {
  const objects: StoredObjectSummary[] = [];
  for await (const object of storage.listObjects(MEDIA_ROOT_PREFIX)) objects.push(object);
  return objects;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${bytes} B`;
}

/** Every object key any workspace's rows point at. Anything else gets deleted. */
export async function loadMediaRows(
  db: Database,
): Promise<{ versions: VersionKeyRow[]; reservationKeys: string[]; projectFiles: ProjectFileKeyRow[] }> {
  const repository = createRepository(db);
  const owners = await listWorkspaceIds(db);

  const versions: VersionKeyRow[] = [];
  const reservationKeys: string[] = [];
  const projectFiles: ProjectFileKeyRow[] = [];
  for (const { workspaceId } of owners) {
    const repo = repository.systemScope(workspaceId, "find referenced media");
    versions.push(
      ...(await repo
        .select({
          id: versionsTable.id,
          workspaceId: versionsTable.workspaceId,
          deliverableId: versionsTable.deliverableId,
          versionNumber: versionsTable.versionNumber,
          originalKey: versionsTable.originalKey,
          hlsMasterKey: versionsTable.hlsMasterKey,
          posterKey: versionsTable.posterKey,
          vttSpriteKey: versionsTable.vttSpriteKey,
        })
        .from(versionsTable)),
    );
    const reservations = await repo
      .select({ objectKey: uploadReservations.objectKey })
      .from(uploadReservations);
    reservationKeys.push(...reservations.map((r) => r.objectKey));
    projectFiles.push(
      ...(await repo.select({ id: projectFilesTable.id, objectKey: projectFilesTable.objectKey }).from(projectFilesTable)),
    );
  }
  return { versions, reservationKeys, projectFiles };
}

export interface PurgeResult {
  readonly objects: number;
  /** Deleted, or with `apply: false` to be deleted. */
  readonly orphans: number;
  readonly bytes: number;
  /** Nobody names them, but they are not a day old, or storage does not say how old. */
  readonly young: number;
  readonly multiparts: number;
}

/** The bucket is read before the rows: an object that gets its row meanwhile is found to have one. */
export async function purgeOrphans(options: {
  readonly storage: Pick<StorageClient, "listObjects" | "deleteObjects" | "listMultipartUploads" | "abortMultipartUpload">;
  readonly loadRows: () => ReturnType<typeof loadMediaRows>;
  readonly apply: boolean;
  readonly now?: Date;
  readonly log?: (line: string) => void;
}): Promise<PurgeResult> {
  const { storage, apply, now = new Date(), log = console.log } = options;
  const isOlder = (since: Date | undefined, age: number) => since !== undefined && now.getTime() - since.getTime() >= age;

  const objects = await collectObjects(storage);
  const { versions, reservationKeys, projectFiles } = await options.loadRows();
  const unnamed = findOrphans(objects, buildReferences(versions, reservationKeys, projectFiles));
  const orphans = unnamed.filter((object) => isOlder(object.lastModified, MIN_ORPHAN_AGE_MS));
  const stale = (await storage.listMultipartUploads(MEDIA_ROOT_PREFIX)).filter((upload) => isOlder(upload.initiated, MIN_MULTIPART_AGE_MS));
  const sizeOf = (list: readonly StoredObjectSummary[]) => list.reduce((sum, { sizeBytes }) => sum + sizeBytes, 0);
  const result = {
    objects: objects.length,
    orphans: orphans.length,
    bytes: sizeOf(orphans),
    young: unnamed.length - orphans.length,
    multiparts: stale.length,
  };

  log(
    `${result.objects} objects (${formatBytes(sizeOf(objects))}) under ${MEDIA_ROOT_PREFIX}; ${result.orphans} orphaned (${formatBytes(result.bytes)}), ` +
      `${result.young} more not a day old yet; ${result.multiparts} uploads left open for two days.`,
  );
  for (const orphan of orphans.slice(0, 10)) log(`  orphan: ${orphan.key}`);
  if (orphans.length > 10) log(`  … and ${orphans.length - 10} more`);
  if (!apply) return result;

  await storage.deleteObjects(orphans.map(({ key }) => key));
  for (const { key, uploadId } of stale) {
    try {
      await storage.abortMultipartUpload(key, uploadId);
    } catch (err) {
      if ((err as { name?: string }).name !== "NoSuchUpload") throw err;
    }
  }
  return result;
}

async function main(): Promise<void> {
  const env = loadApiEnv();
  const apply = process.argv.includes("--apply");
  const bucketArg = process.argv.find((a) => a.startsWith("--bucket="));
  assertPurgeTarget({
    endpoint: env.s3Endpoint,
    bucket: env.s3Bucket,
    confirmedBucket: bucketArg ? bucketArg.slice("--bucket=".length) : null,
  });

  const storage = createStorageClient({
    endpoint: env.s3Endpoint,
    region: env.s3Region,
    bucket: env.s3Bucket,
    accessKeyId: env.s3AccessKeyId,
    secretAccessKey: env.s3SecretAccessKey,
  });
  const handle = createDb(env.databaseUrl);

  try {
    console.log(`Bucket ${env.s3Bucket}:`);
    const { orphans, multiparts } = await purgeOrphans({ storage, loadRows: () => loadMediaRows(handle.db), apply });
    if (!apply) {
      console.log("Dry run. Re-run with --apply to delete the orphaned objects and end the open uploads.");
      return;
    }
    console.log(`Deleted ${orphans} orphaned objects and ended ${multiparts} open uploads.`);
    if (process.argv.includes("--lifecycle")) {
      const isNew = await storage.ensureAbortIncompleteMultipart();
      console.log(isNew ? "The bucket now drops uploads left open for two days." : "The bucket drops uploads left open for two days already.");
    }
  } finally {
    await handle.close();
  }
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err: unknown) => {
    console.error("Orphan purge failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
