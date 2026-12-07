import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import { dbSchema } from "./schema/index.js";

export type DatabaseSchema = typeof dbSchema;
export type Database = NodePgDatabase<DatabaseSchema>;

export interface DbClientHandle {
  db: Database;
  pool: Pool;
  close: () => Promise<void>;
}

export function createPgPool(
  databaseUrl: string,
  options?: Omit<PoolConfig, "connectionString">,
): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: options?.max ?? 10,
    idleTimeoutMillis: options?.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: options?.connectionTimeoutMillis ?? 5_000,
    ...options,
  });
}

export function createDbFromPool(pool: Pool): Database {
  return drizzle(pool, { schema: dbSchema });
}

export function createDb(
  databaseUrl: string,
  options?: Omit<PoolConfig, "connectionString">,
): DbClientHandle {
  const pool = createPgPool(databaseUrl, options);
  const db = createDbFromPool(pool);
  return {
    db,
    pool,
    close: async () => {
      await pool.end();
    },
  };
}
