/**
 * Database roles (ARCHITECTURE §7.3).
 *
 * `app_migrator` owns the schema and runs DDL (migrate, reset, seed).
 * `app_runtime` is what the services connect as: rows only, and it can never
 * change or remove history in `APPEND_ONLY_TABLES`.
 *
 * Roles belong to the whole server, so they are created outside the migrations
 * (`docker/postgres/` on a new volume, `pnpm db:roles` anywhere else).
 */
import { Client, escapeLiteral } from "pg";

export const MIGRATOR_ROLE = "app_migrator";
export const RUNTIME_ROLE = "app_runtime";

/**
 * Tables `app_runtime` may only read and append to. Migration 0013 names the
 * same tables; `db-roles.test.ts` fails if the two differ. A new append-only
 * table needs an entry here and a REVOKE in its own migration.
 */
export const APPEND_ONLY_TABLES = [
  "audit_logs",
  "review_decisions",
  "editor_ledger_entries",
  "canvas_publication_items",
  "canvas_publication_edges",
  "canvas_publication_shapes",
] as const;

/** Tables `app_runtime` may add to and remove from, and never rewrite. A new one needs a REVOKE in its migration. */
export const NEVER_UPDATED_TABLES = ["storyboard_version_frames"] as const;

/**
 * Gives `app_runtime` its rights on the `public` schema, including for tables
 * `app_migrator` creates later. Safe to repeat.
 */
async function applyRuntimeGrants(client: Client): Promise<void> {
  await client.query(`
    GRANT USAGE ON SCHEMA public TO ${RUNTIME_ROLE};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${RUNTIME_ROLE};
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${RUNTIME_ROLE};
    ALTER DEFAULT PRIVILEGES FOR ROLE ${MIGRATOR_ROLE} IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${RUNTIME_ROLE};
    ALTER DEFAULT PRIVILEGES FOR ROLE ${MIGRATOR_ROLE} IN SCHEMA public
      GRANT USAGE, SELECT ON SEQUENCES TO ${RUNTIME_ROLE};
  `);
  const revoked = [
    ...APPEND_ONLY_TABLES.map((table) => ({ table, rights: "UPDATE, DELETE" })),
    ...NEVER_UPDATED_TABLES.map((table) => ({ table, rights: "UPDATE" })),
  ];
  for (const { table, rights } of revoked) {
    const { rows } = await client.query<{ found: boolean }>(
      "SELECT to_regclass($1) IS NOT NULL AS found",
      [`public.${table}`],
    );
    if (rows[0]?.found) {
      await client.query(`REVOKE ${rights} ON public.${table} FROM ${RUNTIME_ROLE}`);
    }
  }
}

/** ALTER statements that hand every object in the app's schemas to `app_migrator`. */
const OWNERSHIP_STATEMENTS = `
  SELECT format('ALTER %s %s OWNER TO ${MIGRATOR_ROLE}', kind, name) AS statement
  FROM (
    SELECT 'SCHEMA' AS kind, quote_ident(n.nspname) AS name, 0 AS step, n.oid, 'pg_namespace'::regclass AS catalog
      FROM pg_namespace n WHERE n.nspname IN ('public', 'drizzle')
    UNION ALL
    SELECT CASE c.relkind
             WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
             WHEN 'S' THEN 'SEQUENCE' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE'
           END,
           format('%I.%I', n.nspname, c.relname), 1, c.oid, 'pg_class'::regclass
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('public', 'drizzle') AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
        -- A sequence owned by a column follows its table.
        AND NOT (c.relkind = 'S' AND EXISTS (
          SELECT 1 FROM pg_depend d
          WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i')))
    UNION ALL
    SELECT CASE t.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END,
           format('%I.%I', n.nspname, t.typname), 2, t.oid, 'pg_type'::regclass
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname IN ('public', 'drizzle') AND t.typtype IN ('e', 'd')
    UNION ALL
    SELECT 'ROUTINE', format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)),
           3, p.oid, 'pg_proc'::regclass
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('public', 'drizzle')
  ) objects
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_depend d
    WHERE d.classid = objects.catalog AND d.objid = objects.oid AND d.deptype = 'e')
  ORDER BY step
`;

export interface ProvisionRolesInput {
  /** Superuser connection to the database the app uses. */
  adminUrl: string;
  migratorPassword: string;
  runtimePassword: string;
  /** `CREATEDB` for `app_migrator`, so tests can make throwaway databases. Never in production. */
  allowCreateDatabase: boolean;
}

/**
 * Creates or updates both roles, makes `app_migrator` the owner of the database
 * and everything in it, and re-applies the runtime grants (a restored backup
 * carries neither). Keeps all data; safe to repeat.
 */
export async function provisionRoles(input: ProvisionRolesInput): Promise<void> {
  if (!input.migratorPassword || !input.runtimePassword) {
    throw new Error("Both role passwords are required.");
  }
  const client = new Client({ connectionString: input.adminUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    const roles = [
      {
        name: MIGRATOR_ROLE,
        password: input.migratorPassword,
        createDb: input.allowCreateDatabase ? "CREATEDB" : "NOCREATEDB",
      },
      { name: RUNTIME_ROLE, password: input.runtimePassword, createDb: "NOCREATEDB" },
    ];
    for (const role of roles) {
      const existing = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role.name]);
      if (existing.rowCount === 0) await client.query(`CREATE ROLE ${role.name}`);
      await client.query(
        `ALTER ROLE ${role.name} WITH LOGIN NOSUPERUSER NOCREATEROLE NOBYPASSRLS NOREPLICATION ` +
          `${role.createDb} PASSWORD ${escapeLiteral(role.password)}`,
      );
    }

    const { rows: database } = await client.query<{ name: string }>(
      "SELECT quote_ident(current_database()) AS name",
    );
    await client.query(`ALTER DATABASE ${database[0]!.name} OWNER TO ${MIGRATOR_ROLE}`);
    await client.query(`GRANT CONNECT ON DATABASE ${database[0]!.name} TO ${RUNTIME_ROLE}`);

    const { rows: statements } = await client.query<{ statement: string }>(OWNERSHIP_STATEMENTS);
    for (const { statement } of statements) await client.query(statement);

    await applyRuntimeGrants(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}
