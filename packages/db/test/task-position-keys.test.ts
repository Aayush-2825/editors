/**
 * Migration 0011 turns integer task positions into fractional-indexing keys in
 * SQL. The keys must be the ones the library itself would produce, and the
 * column must sort them by byte (COLLATE "C"), as the library compares them.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbClientHandle } from "../src/client.js";
import { MIGRATIONS_FOLDER } from "../src/maintenance.js";

const serverUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres_dev_password_change_me@localhost:5432/agency_workspace";
const dbName = `codec_order_keys_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const dbUrl = (() => {
  const url = new URL(serverUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
})();

/** Enough tasks in one column to use the `a`, `b` and `c` key heads. */
const TASKS = 4000;
const admin = createDb(serverUrl, { max: 1 });
let handle: DbClientHandle;
let beforeFolder: string;

/** A copy of the migrations that stops at `lastIndex`. */
async function migrationsUpTo(lastIndex: number): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "codec-migrations-"));
  await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
  const journalPath = path.join(folder, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
    entries: { idx: number }[];
  };
  journal.entries = journal.entries.filter((entry) => entry.idx <= lastIndex);
  await writeFile(journalPath, JSON.stringify(journal));
  return folder;
}

const query = async <Row>(text: string): Promise<Row[]> =>
  (await handle.pool.query(text)).rows as Row[];

beforeAll(async () => {
  await admin.pool.query(`CREATE DATABASE "${dbName}"`);
  handle = createDb(dbUrl, { max: 1 });
  beforeFolder = await migrationsUpTo(10);
  await migrate(drizzle(handle.pool), { migrationsFolder: beforeFolder });

  await query(`INSERT INTO workspaces (id, name, slug) VALUES ('w', 'W', 'w')`);
  await query(
    `INSERT INTO projects (id, workspace_id, name) VALUES ('p1', 'w', 'One'), ('p2', 'w', 'Two')`,
  );
  await query(
    `INSERT INTO workflow_statuses (id, workspace_id, label, system_category) VALUES ('s', 'w', 'Todo', 'todo')`,
  );
  // One column shared by two projects; task n sits at position n.
  await query(
    `INSERT INTO tasks (id, workspace_id, project_id, status_id, title, position)
     SELECT 't' || n, 'w', CASE n % 2 WHEN 0 THEN 'p1' ELSE 'p2' END, 's', 'x', n
     FROM generate_series(0, ${TASKS - 1}) n`,
  );

  await migrate(drizzle(handle.pool), { migrationsFolder: MIGRATIONS_FOLDER });
}, 120_000);

afterAll(async () => {
  await handle?.close();
  await admin.pool.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.close();
  if (beforeFolder) await rm(beforeFolder, { recursive: true, force: true });
});

describe("task order keys", () => {
  it("appending with generateKeyBetween walks a0..az, then b00", () => {
    const keys: string[] = [];
    for (let i = 0; i < 64; i += 1) keys.push(generateKeyBetween(keys.at(-1) ?? null, null));
    expect([keys[0], keys[1], keys[61], keys[62], keys[63]]).toEqual([
      "a0",
      "a1",
      "az",
      "b00",
      "b01",
    ]);
  });

  it("migrated keys are the library's, in the old column order across projects", async () => {
    const rows = await query<{ id: string; position: string }>(
      `SELECT id, position FROM tasks ORDER BY position`,
    );
    expect(rows.map((row) => row.id)).toEqual(Array.from({ length: TASKS }, (_, n) => `t${n}`));
    expect(rows.map((row) => row.position)).toEqual(generateNKeysBetween(null, null, TASKS));
  });

  it("the column sorts keys the way the library compares them", async () => {
    // Includes keys before `a0` (`Zz`) and between neighbours, which a locale collation misorders.
    const keys = [
      "a0",
      generateKeyBetween(null, "a0"),
      generateKeyBetween("a0", "a1"),
      "a1",
      "aZ",
      "aa",
      "b00",
    ];
    await query(`UPDATE tasks SET position = 'z0'`);
    for (const [index, key] of keys.entries()) {
      await query(`UPDATE tasks SET position = '${key}' WHERE id = 't${index}'`);
    }
    const rows = await query<{ position: string }>(
      `SELECT position FROM tasks WHERE position <> 'z0' ORDER BY position`,
    );
    // Default `sort` compares code units: byte order for these ASCII keys.
    expect(rows.map((row) => row.position)).toEqual([...keys].sort());
  });
});
