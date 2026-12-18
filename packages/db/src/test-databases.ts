/**
 * Database access for tests: a migrator handle for DDL, throwaway databases and
 * removing history, and a runtime handle with the rights the services have.
 */
import { inArray, sql } from "drizzle-orm";
import { createDb, type DbClientHandle } from "./client.js";
import { resetDatabase } from "./maintenance.js";
import { editorLedgerEntries } from "./schema/tables.js";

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
  urls: TestDatabaseUrls;
  migrator: DbClientHandle;
  runtime: DbClientHandle;
  /** Updates planner statistics on every `public` table using `app_migrator`. */
  analyze: () => Promise<void>;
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

/**
 * `WITH (FORCE)` would need the right to kill `app_runtime` sessions, which the
 * migrator does not have, so wait for the closed connections to finish instead.
 */
async function dropWhenUnused(admin: DbClientHandle, name: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      await admin.pool.query(`DROP DATABASE IF EXISTS "${name}"`);
      return;
    } catch (error) {
      const inUse = (error as { code?: string }).code === "55006";
      if (!inUse || Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/**
 * A throwaway database on the dev server, owned by `app_migrator`; `drop()`
 * removes it. `migrated: false` leaves it empty.
 */
export async function createTestDatabase(
  label: string,
  options: { migrated?: boolean } = {},
): Promise<TestDatabase> {
  const server = testDatabaseUrls();
  const name = `codec_${label}_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const onThatDatabase = (serverUrl: string) => {
    const url = new URL(serverUrl);
    url.pathname = `/${name}`;
    return url.toString();
  };
  const urls = {
    migrator: onThatDatabase(server.migrator),
    runtime: onThatDatabase(server.runtime),
  };

  const admin = createDb(server.migrator, { max: 1 });
  await admin.pool.query(`CREATE DATABASE "${name}"`);
  if (options.migrated !== false) await resetDatabase(urls.migrator);
  const migrator = createDb(urls.migrator);
  const runtime = createDb(urls.runtime);
  if (options.migrated !== false) await analyzeDatabase(migrator);

  return {
    urls,
    migrator,
    runtime,
    analyze: () => analyzeDatabase(migrator),
    drop: async () => {
      await runtime.close();
      await migrator.close();
      await dropWhenUnused(admin, name);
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
