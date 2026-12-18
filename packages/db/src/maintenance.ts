import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { MIGRATOR_ROLE } from "./roles.js";

/** Folder holding the generated SQL migrations (works from `src/` and `dist/`). */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url));

/** Hosts a destructive reset may target: local machine or the dev docker service. */
export const RESETTABLE_HOSTS: readonly string[] = ["localhost", "127.0.0.1", "::1", "postgres"];

export class ResetRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResetRefusedError";
  }
}

export interface ResetGuardInput {
  databaseUrl: string;
  nodeEnv: string | undefined;
  confirmed: boolean;
}

/**
 * Throws unless a database wipe is clearly a local development action:
 * not production, a local host, and an explicit `--yes`.
 */
export function assertResettable(input: ResetGuardInput): void {
  if ((input.nodeEnv ?? "").toLowerCase() === "production") {
    throw new ResetRefusedError("Refusing to reset a database when NODE_ENV=production.");
  }

  let host: string;
  try {
    host = new URL(input.databaseUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    throw new ResetRefusedError("The database URL is not a valid URL.");
  }

  if (!RESETTABLE_HOSTS.includes(host)) {
    throw new ResetRefusedError(
      `Refusing to reset database on host "${host}". Only ${RESETTABLE_HOSTS.join(", ")} are allowed.`,
    );
  }

  if (!input.confirmed) {
    throw new ResetRefusedError(
      "Resetting drops every table and row. Re-run with --yes to confirm.",
    );
  }
}

/**
 * Applies all pending migrations from `MIGRATIONS_FOLDER`. A migration may report
 * what it did with `RAISE NOTICE` (0019 counts the invitations it canceled);
 * those messages go to `onNotice`, by default the console.
 */
export async function migrateDatabase(
  databaseUrl: string,
  onNotice: (message: string) => void = (message) => console.log(message),
  migrationsFolder: string = MIGRATIONS_FOLDER,
): Promise<void> {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  pool.on("connect", (client) => {
    client.on("notice", (notice) => onNotice(notice.message ?? ""));
  });
  try {
    await migrate(drizzle(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }
}

/**
 * Drops the `public` and `drizzle` schemas, recreates `public` owned by
 * `app_migrator` (when that role exists), and re-applies every migration.
 * Connect as `app_migrator`. Call `assertResettable` first.
 */
export async function resetDatabase(
  databaseUrl: string,
  migrationsFolder: string = MIGRATIONS_FOLDER,
): Promise<void> {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const role = await pool.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [MIGRATOR_ROLE]);
    const owner = role.rowCount ? ` AUTHORIZATION ${MIGRATOR_ROLE}` : "";
    await pool.query(
      `DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public${owner};`,
    );
  } finally {
    await pool.end();
  }
  await migrateDatabase(databaseUrl, undefined, migrationsFolder);
}
