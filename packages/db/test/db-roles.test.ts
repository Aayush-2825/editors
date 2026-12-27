/**
 * `app_migrator` / `app_runtime` (ARCHITECTURE §7.3): what the services can and
 * cannot do, checked on a throwaway database that migration 0013 granted.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIGRATIONS_FOLDER } from "../src/maintenance.js";
import { APPEND_ONLY_TABLES, NEVER_UPDATED_TABLES, provisionRoles, RUNTIME_ROLE } from "../src/roles.js";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

const DENIED = /permission denied/;
const PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE"] as const;

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase("roles");
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

const asRuntime = (text: string) => database.runtime.pool.query(text);
const asMigrator = (text: string) => database.migrator.pool.query(text);

function superuserUrl(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.username = encodeURIComponent(process.env.POSTGRES_USER ?? "postgres");
  url.password = encodeURIComponent(process.env.POSTGRES_PASSWORD ?? "");
  return url.toString();
}

async function privilegesByTable(): Promise<Record<string, string[]>> {
  const { rows } = await database.migrator.pool.query<{ table: string; privileges: string[] }>(
    `SELECT c.relname AS table,
            ARRAY(SELECT p FROM unnest($2::text[]) WITH ORDINALITY AS u(p, i)
                  WHERE has_table_privilege($1, c.oid, p) ORDER BY i) AS privileges
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`,
    [RUNTIME_ROLE, [...PRIVILEGES]],
  );
  return Object.fromEntries(rows.map((row) => [row.table, row.privileges]));
}

function expectedPrivileges(tables: string[]): Record<string, string[]> {
  const appendOnly: readonly string[] = APPEND_ONLY_TABLES;
  return Object.fromEntries(
    tables.map((table) => [
      table,
      appendOnly.includes(table)
        ? ["SELECT", "INSERT"]
        : (NEVER_UPDATED_TABLES as readonly string[]).includes(table)
          ? PRIVILEGES.filter((privilege) => privilege !== "UPDATE")
          : [...PRIVILEGES],
    ]),
  );
}

describe("runtime grants", () => {
  it("connects as two different, unprivileged roles", async () => {
    const attributes = `SELECT current_user AS name, rolsuper, rolcreaterole, rolbypassrls
      FROM pg_roles WHERE rolname = current_user`;
    const none = { rolsuper: false, rolcreaterole: false, rolbypassrls: false };
    expect((await asRuntime(attributes)).rows).toEqual([{ name: "app_runtime", ...none }]);
    expect((await asMigrator(attributes)).rows).toEqual([{ name: "app_migrator", ...none }]);
  });

  it("gives every table full rights except the append-only ones", async () => {
    const actual = await privilegesByTable();
    expect(Object.keys(actual)).toEqual(expect.arrayContaining([...APPEND_ONLY_TABLES]));
    expect(actual).toEqual(expectedPrivileges(Object.keys(actual)));
  });

  it.each(APPEND_ONLY_TABLES)("denies the runtime role UPDATE and DELETE on %s", async (table) => {
    await expect(asRuntime(`UPDATE ${table} SET workspace_id = workspace_id`)).rejects.toThrow(DENIED);
    await expect(asRuntime(`DELETE FROM ${table}`)).rejects.toThrow(DENIED);
    await expect(asRuntime(`TRUNCATE ${table}`)).rejects.toThrow(DENIED);
    await expect(asMigrator(`DELETE FROM ${table}`)).resolves.toBeDefined();
  });

  it("denies the runtime role DDL", async () => {
    await expect(asRuntime("CREATE TABLE intruder (id text)")).rejects.toThrow(DENIED);
    await expect(asRuntime("CREATE SCHEMA intruder")).rejects.toThrow(DENIED);
    await expect(asRuntime("DROP TABLE workspaces CASCADE")).rejects.toThrow(/must be owner/);
    await expect(asRuntime("ALTER TABLE audit_logs DISABLE TRIGGER ALL")).rejects.toThrow(
      /must be owner/,
    );
  });

  it("grants rights on tables the migrator creates later", async () => {
    await asMigrator("CREATE TABLE later_table (id text)");
    try {
      expect((await privilegesByTable()).later_table).toEqual([...PRIVILEGES]);
    } finally {
      await asMigrator("DROP TABLE later_table");
    }
  });

  it("cascades a workspace deletion into review history, but never into the ledger", async () => {
    const [user, workspace, project, deliverable, version, request, reviewer] = Array.from(
      { length: 7 },
      () => randomUUID(),
    );
    const history = (withLedger: boolean) => `
      INSERT INTO users (id, name, email) VALUES ('${user}', 'Maya Okafor', 'maya-${workspace}@starship.test')
        ON CONFLICT DO NOTHING;
      INSERT INTO workspaces (id, name, slug) VALUES ('${workspace}', 'Starship Studio', 'starship');
      INSERT INTO projects (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'Spring Launch');
      INSERT INTO deliverables (id, workspace_id, project_id, name)
        VALUES ('${deliverable}', '${workspace}', '${project}', 'Hero film 60s');
      INSERT INTO versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by)
        VALUES ('${version}', '${workspace}', '${deliverable}', 1, 'hero.mp4', '${user}');
      INSERT INTO review_requests (id, workspace_id, project_id, deliverable_id, version_id, stage, status_before, requested_by)
        VALUES ('${request}', '${workspace}', '${project}', '${deliverable}', '${version}', 'internal', 'draft', '${user}');
      INSERT INTO review_request_reviewers (id, workspace_id, request_id, user_id)
        VALUES ('${reviewer}', '${workspace}', '${request}', '${user}');
      INSERT INTO review_decisions (id, workspace_id, request_id, reviewer_id, decision, decided_by_kind, decided_by_id)
        VALUES ('${randomUUID()}', '${workspace}', '${request}', '${reviewer}', 'approve', 'member', '${user}');
      INSERT INTO audit_logs (id, workspace_id, action, target_type, target_id)
        VALUES ('${randomUUID()}', '${workspace}', 'workspace.created', 'workspace', '${workspace}');
      ${
        withLedger
          ? `INSERT INTO editor_ledger_entries (id, workspace_id, editor_user_id, entry_type, amount_cents, note)
               VALUES ('${randomUUID()}', '${workspace}', '${user}', 'tip', 500, 'Launch bonus');`
          : ""
      }`;

    // Invariant 14 (A8): the ledger keeps the workspace, so the deletion fails.
    await asRuntime(history(true));
    await expect(asRuntime(`DELETE FROM workspaces WHERE id = '${workspace}'`)).rejects.toMatchObject({ code: "23503" });
    const { rows: kept } = await asRuntime(`SELECT count(*)::int AS entries FROM editor_ledger_entries WHERE workspace_id = '${workspace}'`);
    expect(kept).toEqual([{ entries: 1 }]);
  });

  it("cascades a workspace without ledger rows into its review history", async () => {
    const [user, workspace, project, deliverable, version, request, reviewer] = Array.from(
      { length: 7 },
      () => randomUUID(),
    );
    await asRuntime(`
      INSERT INTO users (id, name, email) VALUES ('${user}', 'Maya Okafor', 'maya2@starship.test');
      INSERT INTO workspaces (id, name, slug) VALUES ('${workspace}', 'Starship Studio', 'starship-two');
      INSERT INTO projects (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'Spring Launch');
      INSERT INTO deliverables (id, workspace_id, project_id, name)
        VALUES ('${deliverable}', '${workspace}', '${project}', 'Hero film 60s');
      INSERT INTO versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by)
        VALUES ('${version}', '${workspace}', '${deliverable}', 1, 'hero.mp4', '${user}');
      INSERT INTO review_requests (id, workspace_id, project_id, deliverable_id, version_id, stage, status_before, requested_by)
        VALUES ('${request}', '${workspace}', '${project}', '${deliverable}', '${version}', 'internal', 'draft', '${user}');
      INSERT INTO review_request_reviewers (id, workspace_id, request_id, user_id)
        VALUES ('${reviewer}', '${workspace}', '${request}', '${user}');
      INSERT INTO review_decisions (id, workspace_id, request_id, reviewer_id, decision, decided_by_kind, decided_by_id)
        VALUES ('${randomUUID()}', '${workspace}', '${request}', '${reviewer}', 'approve', 'member', '${user}');
      INSERT INTO audit_logs (id, workspace_id, action, target_type, target_id)
        VALUES ('${randomUUID()}', '${workspace}', 'workspace.created', 'workspace', '${workspace}');
    `);

    await asRuntime(`DELETE FROM workspaces WHERE id = '${workspace}'`);

    const { rows } = await asRuntime(`
      SELECT (SELECT count(*)::int FROM review_decisions WHERE request_id = '${request}') AS decisions,
             (SELECT count(*)::int FROM audit_logs WHERE workspace_id IS NULL AND target_id = '${workspace}') AS audit_rows
    `);
    // The audit trail outlives its workspace.
    expect(rows).toEqual([{ decisions: 0, audit_rows: 1 }]);
  });
});

describe("migration 0013", () => {
  const migration = () =>
    readFile(path.join(MIGRATIONS_FOLDER, "0013_a4_3_runtime_grants.sql"), "utf8");

  it("does nothing on a server without the roles", async () => {
    // Renamed inside a transaction that is rolled back, so no other session sees it.
    const client = new Client({ connectionString: superuserUrl(database.urls.migrator) });
    const notices: string[] = [];
    client.on("notice", (notice) => notices.push(notice.message ?? ""));
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query(`ALTER ROLE ${RUNTIME_ROLE} RENAME TO app_runtime_absent`);
      await client.query(await migration());
      expect(notices.join(" ")).toContain("pnpm db:roles");
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
  });
});

describe("db:roles", () => {
  it("hands a superuser's database to app_migrator and grants the runtime role", async () => {
    const old = await createTestDatabase("adopt", { migrated: false });
    const admin = new Client({ connectionString: superuserUrl(old.urls.migrator) });
    await admin.connect();
    try {
      // How a database from before A4.3 looks: everything owned by the superuser.
      await admin.query("ALTER DATABASE " + new URL(old.urls.migrator).pathname.slice(1) + " OWNER TO CURRENT_USER");
      await admin.query(`
        CREATE SCHEMA drizzle;
        CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text);
        CREATE TABLE public.audit_logs (id text PRIMARY KEY);
        CREATE TABLE public.projects (id serial PRIMARY KEY, name text);
        INSERT INTO public.projects (name) VALUES ('Spring Launch');
      `);

      const input = {
        adminUrl: superuserUrl(old.urls.migrator),
        migratorPassword: process.env.APP_MIGRATOR_PASSWORD ?? "",
        runtimePassword: process.env.APP_RUNTIME_PASSWORD ?? "",
        allowCreateDatabase: true,
      };
      await provisionRoles(input);
      await provisionRoles(input);

      const { rows: owners } = await admin.query(
        `SELECT DISTINCT pg_get_userbyid(c.relowner) AS owner
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname IN ('public', 'drizzle')`,
      );
      expect(owners).toEqual([{ owner: "app_migrator" }]);

      await old.runtime.pool.query("INSERT INTO projects (name) VALUES ('Autumn Launch')");
      expect((await old.runtime.pool.query("SELECT count(*)::int AS n FROM projects")).rows).toEqual([
        { n: 2 },
      ]);
      await expect(old.runtime.pool.query("DELETE FROM audit_logs")).rejects.toThrow(DENIED);
      await expect(old.migrator.pool.query("ALTER TABLE projects ADD COLUMN note text")).resolves.toBeDefined();
    } finally {
      await admin.end();
      await old.drop();
    }
  }, 60_000);
});
