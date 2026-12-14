/**
 * Database access for tests: a migrator handle for DDL, throwaway databases and
 * removing history, and a runtime handle with the rights the services have.
 */
import { createDb, type DbClientHandle } from "./client.js";
import { resetDatabase } from "./maintenance.js";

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
  drop: () => Promise<void>;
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

  return {
    urls,
    migrator,
    runtime,
    drop: async () => {
      await runtime.close();
      await migrator.close();
      await dropWhenUnused(admin, name);
      await admin.close();
    },
  };
}
