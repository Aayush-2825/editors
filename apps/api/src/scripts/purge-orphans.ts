/**
 * `pnpm storage:purge-orphans` — deletes media objects that no database row
 * references (ARCHITECTURE §7.4 step "delete orphaned R2 objects").
 *
 * Dry run by default; `--apply` deletes. Understands both key layouts:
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
const DELETE_BATCH_SIZE = 1000;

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
    const { versions, reservationKeys, projectFiles } = await loadMediaRows(handle.db);

    const objects = await collectObjects(storage);
    const refs = buildReferences(versions, reservationKeys, projectFiles);
    const orphans = findOrphans(objects, refs);
    const orphanBytes = orphans.reduce((sum, o) => sum + o.sizeBytes, 0);
    const totalBytes = objects.reduce((sum, o) => sum + o.sizeBytes, 0);

    console.log(
      `Bucket ${env.s3Bucket}: ${objects.length} objects (${formatBytes(totalBytes)}) under ${MEDIA_ROOT_PREFIX}; ` +
        `${orphans.length} orphaned (${formatBytes(orphanBytes)}).`,
    );
    for (const orphan of orphans.slice(0, 10)) console.log(`  orphan: ${orphan.key}`);
    if (orphans.length > 10) console.log(`  … and ${orphans.length - 10} more`);

    if (!apply) {
      console.log("Dry run. Re-run with --apply to delete the orphaned objects.");
      return;
    }
    for (let i = 0; i < orphans.length; i += DELETE_BATCH_SIZE) {
      await storage.deleteObjects(orphans.slice(i, i + DELETE_BATCH_SIZE).map((o) => o.key));
    }
    console.log(`Deleted ${orphans.length} orphaned objects.`);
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
