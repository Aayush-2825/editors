/**
 * Database access for tests: a migrator handle for DDL, throwaway databases and
 * removing history, and a runtime handle with the rights the services have.
 *
 * Migrated test databases are cloned from one hash-keyed template database per
 * migrations folder + journal state, built atomically under a Postgres advisory
 * lock so parallel workers never race.
 */
import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { inArray, sql } from "drizzle-orm";
import { Client } from "pg";
import { createDb, type DbClientHandle } from "./client.js";
import { MIGRATIONS_FOLDER, resetDatabase } from "./maintenance.js";
import { editorLedgerEntries } from "./schema/tables.js";

/** Prefix for migrated template databases created by this module. */
export const TEMPLATE_DB_PREFIX = "codec_test_tpl_";
/** Prefix for temporary build databases renamed into place once migrated. */
export const TEMPLATE_DB_BUILD_PREFIX = "codec_test_tpl_tmp_";
/** Strict pattern matching template databases created by this module. */
export const TEMPLATE_DB_PATTERN = /^codec_test_tpl_[0-9a-f]{16}$/;
/** Strict pattern matching in-progress template build databases. */
export const TEMPLATE_DB_BUILD_PATTERN = /^codec_test_tpl_tmp_[0-9a-f]{16}_[0-9a-f]{8}$/;
/** Strict pattern matching throwaway test databases created by this module. */
export const TEST_DB_PATTERN = /^codec_[a-z0-9_]+_test_\d+_\d+$/;

const TEST_LABEL_PATTERN = /^[a-z0-9_]+$/;
/** Advisory lock namespace ("CODE" in ASCII) for template build/clone coordination. */
const TEMPLATE_LOCK_NAMESPACE = 0x434f4445;

/** Repo root `.env` (from `src/` and `dist/`). Variables already set win. */
function loadRootEnv(): void {
  try {
    process.loadEnvFile(new URL("../../../.env", import.meta.url));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export interface TestDatabaseUrls {
  /** `app_migrator`: owns the schema. */
  migrator: string;
  /** `app_runtime`: what api, realtime and worker connect as. */
  runtime: string;
}

export function testDatabaseUrls(): TestDatabaseUrls {
  loadRootEnv();
  const migrator = process.env.MIGRATOR_DATABASE_URL;
  const runtime = process.env.DATABASE_URL;
  if (!migrator || !runtime) {
    throw new Error(
      "Tests need MIGRATOR_DATABASE_URL and DATABASE_URL (see .env.example), and `pnpm db:roles` run once.",
    );
  }
  return { migrator, runtime };
}

export interface TestDatabase {
  name: string;
  /** Template database name used to clone this database, if migrated via template. */
  templateName?: string;
  urls: TestDatabaseUrls;
  migrator: DbClientHandle;
  runtime: DbClientHandle;
  /** Updates planner statistics on every `public` table using `app_migrator`. */
  analyze: () => Promise<void>;
  drop: () => Promise<void>;
}

export interface CreateTestDatabaseOptions {
  /** `false` leaves the database empty (no template clone or migrations). */
  migrated?: boolean;
  /** Override the migrations folder (used when testing template rebuilds). */
  migrationsFolder?: string;
}

export interface EnsureTemplateResult {
  name: string;
  hash: string;
  /** `true` if this call built and renamed a fresh template database. */
  created: boolean;
  /** Drops only this exact template database (guarded by name pattern). */
  drop: () => Promise<void>;
}

/** Updates planner statistics on every `public` table using `app_migrator`. */
export async function analyzeDatabase(migrator: DbClientHandle): Promise<void> {
  const { rows } = await migrator.pool.query<{ stmt: string | null }>(
    "SELECT 'ANALYZE ' || string_agg(format('%I.%I', schemaname, tablename), ', ') AS stmt FROM pg_tables WHERE schemaname = 'public'",
  );
  const stmt = rows[0]?.stmt;
  if (stmt) await migrator.pool.query(stmt);
}

function replaceDatabaseName(serverUrl: string, dbName: string): string {
  const url = new URL(serverUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
}

function templateLockKey(templateName: string): number {
  const digest = createHash("sha256").update(templateName).digest();
  return digest.readInt32BE(0);
}

function assertTemplateDatabaseName(name: string): void {
  if (!TEMPLATE_DB_PATTERN.test(name) && !TEMPLATE_DB_BUILD_PATTERN.test(name)) {
    throw new Error(`Refusing to operate on non-template database name "${name}".`);
  }
}

function assertManagedTestDatabaseName(name: string): void {
  if (!TEST_DB_PATTERN.test(name)) {
    throw new Error(`Refusing to drop non-test database name "${name}".`);
  }
}

/**
 * Computes a deterministic 16-hex SHA-256 digest of every file inside
 * `migrationsFolder` (including all `.sql` migrations and `meta/_journal.json`).
 */
export async function hashMigrationsFolder(
  migrationsFolder: string = MIGRATIONS_FOLDER,
): Promise<string> {
  const files: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        files.push(rel);
      }
    }
  };
  await walk(migrationsFolder, "");
  files.sort();

  const hash = createHash("sha256");
  for (const rel of files) {
    const content = await readFile(path.join(migrationsFolder, rel));
    hash.update(rel);
    hash.update("\0");
    hash.update(String(content.length));
    hash.update("\0");
    hash.update(content);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/** Retries an operation while Postgres reports SQLSTATE `55006` (object_in_use). */
async function retryWhileInUse(operation: () => Promise<void>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await operation();
      return;
    } catch (error) {
      const inUse = (error as { code?: string }).code === "55006";
      if (!inUse || Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/**
 * `WITH (FORCE)` would need the right to kill `app_runtime` sessions, which the
 * migrator does not have, so wait for the closed connections to finish instead.
 */
async function dropWhenUnused(queryable: { query: Client["query"] }, name: string): Promise<void> {
  if (!TEST_DB_PATTERN.test(name) && !TEMPLATE_DB_PATTERN.test(name) && !TEMPLATE_DB_BUILD_PATTERN.test(name)) {
    throw new Error(`Refusing to drop database "${name}": does not match any managed test pattern.`);
  }
  await retryWhileInUse(async () => {
    await queryable.query(`DROP DATABASE IF EXISTS "${name}"`);
  });
}

async function withTemplateLock<T>(
  migratorUrl: string,
  templateName: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const lockKey = templateLockKey(templateName);
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  let locked = false;
  try {
    await client.query("SELECT pg_advisory_lock($1, $2)", [TEMPLATE_LOCK_NAMESPACE, lockKey]);
    locked = true;
    return await fn(client);
  } finally {
    if (locked) {
      await client.query("SELECT pg_advisory_unlock($1, $2)", [TEMPLATE_LOCK_NAMESPACE, lockKey]).catch(() => undefined);
    }
    await client.end().catch(() => undefined);
  }
}

async function databaseExists(client: Client, name: string): Promise<boolean> {
  const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
  return Boolean(rowCount);
}

/**
 * Ensures the migrated template database exists while the caller already holds
 * the template's advisory lock. Builds into a temporary database name and
 * atomically renames it into place so partial builds are never visible.
 */
async function ensureTemplateUnderLock(
  client: Client,
  migratorUrl: string,
  migrationsFolder: string,
  templateName: string,
  hash: string,
): Promise<boolean> {
  if (await databaseExists(client, templateName)) {
    return false;
  }

  const buildName = `${TEMPLATE_DB_BUILD_PREFIX}${hash}_${randomBytes(4).toString("hex")}`;
  const buildUrl = replaceDatabaseName(migratorUrl, buildName);
  await client.query(`CREATE DATABASE "${buildName}"`);
  let renamed = false;
  try {
    await resetDatabase(buildUrl, migrationsFolder);
    const buildHandle = createDb(buildUrl, { max: 1 });
    try {
      await analyzeDatabase(buildHandle);
    } finally {
      await buildHandle.close();
    }
    await client.query(`ALTER DATABASE "${buildName}" WITH ALLOW_CONNECTIONS false`);
    await retryWhileInUse(async () => {
      await client.query(`ALTER DATABASE "${buildName}" RENAME TO "${templateName}"`);
    });
    renamed = true;
    await client.query(`ALTER DATABASE "${templateName}" WITH IS_TEMPLATE true`);
    return true;
  } catch (error) {
    if (!renamed) {
      await dropWhenUnused(client, buildName).catch(() => undefined);
    }
    throw error;
  }
}

/**
 * Ensures a migrated template database matching `migrationsFolder` exists,
 * building it under a Postgres advisory lock if missing.
 */
export async function ensureTemplateDatabase(
  options: { migrationsFolder?: string; migratorUrl?: string } = {},
): Promise<EnsureTemplateResult> {
  const migratorUrl = options.migratorUrl ?? testDatabaseUrls().migrator;
  const migrationsFolder = options.migrationsFolder ?? MIGRATIONS_FOLDER;
  const hash = await hashMigrationsFolder(migrationsFolder);
  const name = `${TEMPLATE_DB_PREFIX}${hash}`;
  assertTemplateDatabaseName(name);

  const created = await withTemplateLock(migratorUrl, name, (client) =>
    ensureTemplateUnderLock(client, migratorUrl, migrationsFolder, name, hash),
  );

  return {
    name,
    hash,
    created,
    drop: () => dropTestTemplate(name, migratorUrl),
  };
}

/**
 * Lists template databases matching `TEMPLATE_DB_PATTERN`. Read-only helper;
 * never drops anything automatically.
 */
export async function listTestTemplates(
  migratorUrl: string = testDatabaseUrls().migrator,
): Promise<string[]> {
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ datname: string }>(
      "SELECT datname FROM pg_database WHERE datname LIKE $1 ORDER BY datname",
      [`${TEMPLATE_DB_PREFIX}%`],
    );
    return rows.map((row) => row.datname).filter((name) => TEMPLATE_DB_PATTERN.test(name));
  } finally {
    await client.end();
  }
}

/**
 * Drops a single template (or leftover build) database created by this module.
 * Throws if `templateName` does not match the strict template name patterns.
 */
export async function dropTestTemplate(
  templateName: string,
  migratorUrl: string = testDatabaseUrls().migrator,
): Promise<void> {
  assertTemplateDatabaseName(templateName);
  await withTemplateLock(migratorUrl, templateName, async (client) => {
    const { rows } = await client.query<{ datistemplate: boolean }>(
      "SELECT datistemplate FROM pg_database WHERE datname = $1",
      [templateName],
    );
    const row = rows[0];
    if (!row) return;
    if (row.datistemplate) {
      await client.query(`ALTER DATABASE "${templateName}" WITH IS_TEMPLATE false`);
    }
    await dropWhenUnused(client, templateName);
  });
}

/**
 * A throwaway database on the dev server, owned by `app_migrator`; `drop()`
 * removes only that database. When `migrated` is not `false`, clones from a
 * hash-keyed migrated template database built under a Postgres advisory lock.
 * Callers that seed or bulk-seed rows must still call `database.analyze()` /
 * `analyzeTestDatabase()` afterwards.
 */
export async function createTestDatabase(
  label: string,
  options: CreateTestDatabaseOptions = {},
): Promise<TestDatabase> {
  if (!TEST_LABEL_PATTERN.test(label)) {
    throw new Error(`Invalid test database label "${label}". Expected lowercase letters, digits, or underscores.`);
  }
  const server = testDatabaseUrls();
  const name = `codec_${label}_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  assertManagedTestDatabaseName(name);
  const urls = {
    migrator: replaceDatabaseName(server.migrator, name),
    runtime: replaceDatabaseName(server.runtime, name),
  };

  const admin = createDb(server.migrator, { max: 1 });
  let templateName: string | undefined;
  try {
    if (options.migrated === false) {
      await admin.pool.query(`CREATE DATABASE "${name}"`);
    } else {
      const migrationsFolder = options.migrationsFolder ?? MIGRATIONS_FOLDER;
      const hash = await hashMigrationsFolder(migrationsFolder);
      templateName = `${TEMPLATE_DB_PREFIX}${hash}`;
      assertTemplateDatabaseName(templateName);

      await withTemplateLock(server.migrator, templateName, async (client) => {
        for (let attempt = 0; attempt < 2; attempt++) {
          await ensureTemplateUnderLock(client, server.migrator, migrationsFolder, templateName!, hash);
          try {
            await retryWhileInUse(async () => {
              await client.query(`CREATE DATABASE "${name}" TEMPLATE "${templateName!}"`);
            });
            return;
          } catch (error) {
            const missingTemplate = (error as { code?: string }).code === "3D000";
            if (!missingTemplate || attempt === 1) throw error;
          }
        }
      });
    }
  } catch (error) {
    await dropWhenUnused(admin.pool, name).catch(() => undefined);
    await admin.close().catch(() => undefined);
    throw error;
  }

  const migrator = createDb(urls.migrator);
  const runtime = createDb(urls.runtime);

  return {
    name,
    ...(templateName ? { templateName } : {}),
    urls,
    migrator,
    runtime,
    analyze: () => analyzeDatabase(migrator),
    drop: async () => {
      await runtime.close();
      await migrator.close();
      await dropWhenUnused(admin.pool, name);
      await admin.close();
    },
  };
}

/**
 * Test cleanup: deletes the workspaces' ledger rows as `app_migrator`. Ledger
 * rows are permanent (Invariant 14): `app_runtime` cannot delete them and no
 * FK cascades into them, so a test workspace that earned anything cannot be
 * deleted until they are gone.
 */
export async function purgeLedgerForTests(workspaceIds: readonly string[], migratorUrl = testDatabaseUrls().migrator): Promise<void> {
  if (workspaceIds.length === 0) return;
  const handle = createDb(migratorUrl);
  try {
    await handle.db.delete(editorLedgerEntries).where(inArray(editorLedgerEntries.workspaceId, [...workspaceIds]));
  } finally {
    await handle.close();
  }
}

/**
 * Returns once `count` statements of this test database wait for a lock, and
 * throws when they never do: a race test that goes on without its race would
 * pass whatever the code locks.
 */
export async function waitForLockWaits(pool: DbClientHandle["pool"], count: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    if (rows[0].n >= count) return;
    if (Date.now() >= deadline) throw new Error(`Expected ${count} statements waiting on a lock, saw ${rows[0].n}.`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * The id of the transaction that last wrote each row (`xmin`), for checking
 * that writes commit together (§6.1): rows from one transaction share it.
 */
export async function writtenByTransaction(
  db: DbClientHandle["db"],
  table: string,
  ids: readonly (string | bigint)[],
): Promise<string[]> {
  const result = await db.execute<{ xmin: string }>(
    sql`SELECT xmin::text AS xmin FROM ${sql.identifier(table)} WHERE id IN (${sql.join(
      ids.map((id) => sql`${typeof id === "bigint" ? id.toString() : id}`),
      sql`, `,
    )})`,
  );
  return result.rows.map((row) => row.xmin);
}
