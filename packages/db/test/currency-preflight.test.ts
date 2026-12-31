/**
 * scripts/currency-preflight.sql, run on a database as it was before migration 0033 (where it has to
 * answer before the migration's CHECK does) and on a current one.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDatabase } from "../src/maintenance.js";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));
const script = () => readFile(new URL("../../../scripts/currency-preflight.sql", import.meta.url), "utf8");

let database: TestDatabase;
let priorFolder: string;

beforeAll(async () => {
  database = await createTestDatabase("currency_preflight", { migrated: false });
  priorFolder = await mkdtemp(join(tmpdir(), "codec-preflight-"));
  await cp(migrationsFolder, priorFolder, { recursive: true });
  const path = join(priorFolder, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(path, "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 32);
  await writeFile(path, JSON.stringify(journal));
  await migrateDatabase(database.urls.migrator, () => undefined, priorFolder);
}, 120_000);
afterAll(async () => {
  await database?.drop();
  if (priorFolder) await rm(priorFolder, { recursive: true, force: true });
});

/** The script's one result set, as `check → [count, verdict]`. It runs as the runtime role. */
async function preflight() {
  const answer = (await database.runtime.pool.query(await script())) as unknown as { rows: Record<string, string>[] }[];
  const rows = answer.flatMap((result) => result.rows ?? []);
  return Object.fromEntries(rows.map((row) => [row["check"], [Number(row["count"]), row["verdict"]]]));
}

const invoice = (id: string, workspaceId: string, currency: string, externalId: string | null = null) =>
  database.migrator.pool.query(
    `INSERT INTO workspace_invoices (id, workspace_id, amount_cents, currency, external_id, due_at) VALUES ($1, $2, 100, $3, $4, now())`,
    [id, workspaceId, currency, externalId],
  );

describe("the currency preflight", () => {
  it("answers ok on a database with no invoices", async () => {
    expect(await preflight()).toEqual({
      "invoices": [0, "info"],
      "invoices with a missing currency": [0, "ok"],
      "invoices with an unsupported currency": [0, "ok"],
      "workspaces with a missing or unsupported currency": [0, "ok"],
      "workspaces with more than one currency": [0, "ok"],
      "duplicate external ids": [0, "ok"],
    });
  });

  it("counts blank, unsupported, mixed and duplicated ones, and changes nothing", async () => {
    await database.migrator.pool.query(
      `INSERT INTO workspaces (id, name, slug) VALUES ('a', 'A', 'pre-a'), ('b', 'B', 'pre-b'), ('c', 'C', 'pre-c'), ('d', 'D', 'pre-d')`,
    );
    await invoice("1", "a", "USD");
    await invoice("2", "a", "INR");
    await invoice("3", "b", "");
    await invoice("4", "b", "  ");
    await invoice("5", "c", "EUR", "same");
    await invoice("6", "c", "usd", "same");
    await invoice("7", "d", "INR");
    const before = (await database.migrator.pool.query("SELECT * FROM workspace_invoices ORDER BY id")).rows;

    const expected = {
      "invoices": [7, "info"],
      "invoices with a missing currency": [2, "STOP"],
      "invoices with an unsupported currency": [2, "STOP"],
      "workspaces with a missing or unsupported currency": [2, "STOP"],
      // a: USD and INR. c: EUR and usd. b holds only blanks, which are not a currency to mix.
      "workspaces with more than one currency": [2, "REVIEW"],
      "duplicate external ids": [1, "STOP"],
    };
    expect(await preflight()).toEqual(expected);
    expect((await database.migrator.pool.query("SELECT * FROM workspace_invoices ORDER BY id")).rows).toEqual(before);
  });

  it("opens a read-only transaction and ends it", async () => {
    const statements = (await script()).replaceAll(/^--.*$/gm, "").split(";").map((part) => part.trim()).filter(Boolean);
    expect(statements[0]).toBe("BEGIN TRANSACTION READ ONLY");
    expect(statements.at(-1)).toBe("ROLLBACK");
    expect(statements).toHaveLength(3);
  });

  it("answers the same once 0033 has run on data that passes it", async () => {
    await database.migrator.pool.query("DELETE FROM workspace_invoices WHERE id IN ('3', '4', '5', '6')");
    await migrateDatabase(database.urls.migrator, () => undefined, migrationsFolder);
    expect(await preflight()).toMatchObject({
      "invoices": [3, "info"],
      "invoices with an unsupported currency": [0, "ok"],
      "workspaces with more than one currency": [1, "REVIEW"],
    });
  });
});
