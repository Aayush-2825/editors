/**
 * What apps hold in place of the database (§5.3). It has no query methods: it
 * can only be passed to `createRepository`, `createGlobalRepo`, the lookups and
 * the named helpers in this package.
 */
import type { PoolConfig } from "pg";
import { createDb as createRawDb, type Database as RawDatabase } from "./client.js";

export interface Database {
  readonly _: object;
}

export interface DbClientHandle {
  db: Database;
  close: () => Promise<void>;
}

export function createDb(
  databaseUrl: string,
  options?: Omit<PoolConfig, "connectionString">,
): DbClientHandle {
  const { db, close } = createRawDb(databaseUrl, options);
  return { db, close };
}

/** Inside this package only: every handle is a Drizzle database at runtime. */
export function rawDatabase(handle: Database): RawDatabase {
  return handle as RawDatabase;
}
