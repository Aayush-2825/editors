/**
 * Migration 0033 over invoices written before it: a database is migrated to 0032, given a plan and a
 * storage invoice, and migrated on. Each is told what it was for, and the new rules hold.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDatabase, MIGRATIONS_FOLDER } from "../src/maintenance.js";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let folder: string;
let database: TestDatabase;

beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "codec-migrations-"));
  await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
  const journalPath = path.join(folder, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 32);
  await writeFile(journalPath, JSON.stringify(journal));

  database = await createTestDatabase("billing_automation", { migrated: false });
  await migrate(drizzle(database.migrator.pool), { migrationsFolder: folder });
  await database.migrator.pool.query(`
    INSERT INTO workspaces (id, name, slug) VALUES ('w', 'W', 'billing-ws');
    INSERT INTO workspace_invoices (id, workspace_id, amount_cents, currency, due_at, storage_gb) VALUES
      ('plan', 'w', 9900, 'USD', now(), NULL), ('storage', 'w', 500, 'INR', now(), 5)`);
  await migrateDatabase(database.urls.migrator);
}, 120_000);
afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  if (database) await database.drop();
});

const refused = (sql: string) => expect(database.migrator.pool.query(sql)).rejects.toMatchObject({ code: "23514" });

describe("0033 over older invoices", () => {
  it("tells a storage purchase from a plan invoice, and gives neither a number or a period", async () => {
    const { rows } = await database.migrator.pool.query("SELECT id, kind, number, period_start, tax_cents FROM workspace_invoices ORDER BY id");
    expect(rows).toEqual([
      { id: "plan", kind: "plan", number: null, period_start: null, tax_cents: 0 },
      { id: "storage", kind: "storage", number: null, period_start: null, tax_cents: 0 },
    ]);
  });

  it("keeps amounts and number counters from going below zero", async () => {
    await refused(`INSERT INTO billing_payment_attempts (id, workspace_id, invoice_id, provider, amount_cents, currency) VALUES ('a', 'w', 'plan', 'stripe', -1, 'USD')`);
    await refused(`INSERT INTO workspace_invoice_lines (id, workspace_id, invoice_id, position, kind, description, amount_cents) VALUES ('l', 'w', 'plan', 0, 'plan', 'x', -1)`);
    await refused(`INSERT INTO billing_document_counters (series, year, last_number) VALUES ('INV', 2026, -1)`);
    await refused(`INSERT INTO billing_document_counters (series, year) VALUES ('XXX', 2026)`);
  });
});
