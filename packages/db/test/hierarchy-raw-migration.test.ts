/**
 * Migration 0023 on a database that already holds work, from each version it
 * may meet: every project becomes one directly under its client, every file
 * lands at the raw root, and nothing is invented, moved or removed.
 */
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { describe, expect, it } from "vitest";
import { migrateDatabase, MIGRATIONS_FOLDER } from "../src/maintenance.js";
import { createTestDatabase } from "../src/test-databases.js";

/** A copy of the migrations folder that stops after `lastIdx`. */
async function migrationsUpTo(lastIdx: number): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "codec-migrations-"));
  await cp(MIGRATIONS_FOLDER, dir, { recursive: true });
  const journalPath = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((entry) => entry.idx <= lastIdx);
  await writeFile(journalPath, JSON.stringify(journal));
  return dir;
}

describe("0023 on existing data", () => {
  it.each([21, 22])("from migration %i", async (from) => {
    const folder = await migrationsUpTo(from);
    const database = await createTestDatabase(`hierarchy_from_${from}`, { migrated: false });
    const q = async (text: string, values: unknown[] = []) => (await database.migrator.pool.query(text, values)).rows;
    try {
      await migrate(drizzle(database.migrator.pool), { migrationsFolder: folder });
      const [ws, file] = [randomUUID(), randomUUID()];
      await q(`insert into workspaces (id, name, slug) values ($1, 'A', 'a-ws')`, [ws]);
      await q(`insert into users (id, name, email) values ('u1', 'Asha', 'asha@a.test')`);
      await q(`insert into clients (id, workspace_id, name) values ('acme', $1, 'Acme')`, [ws]);
      await q(`insert into projects (id, workspace_id, client_id, name) values ('p1', $1, 'acme', 'P1'), ('p2', $1, null, 'P2')`, [ws]);
      await q(
        `insert into project_files (id, workspace_id, project_id, name, kind, mime_type, size_bytes, object_key, uploaded_by)
         values ($1, $2, 'p1', 'raw.mov', 'raw', 'video/quicktime', 7, 'k', 'u1')`,
        [file, ws],
      );

      await migrateDatabase(database.urls.migrator, () => undefined);

      expect(await q(`select id, name, client_id, container_id, root_key from projects order by id`)).toEqual([
        { id: "p1", name: "P1", client_id: "acme", container_id: null, root_key: "acme" },
        { id: "p2", name: "P2", client_id: null, container_id: null, root_key: "none" },
      ]);
      expect(await q(`select id, raw_folder_id, row_version, deleted_at, purge_after from project_files`)).toEqual([
        { id: file, raw_folder_id: null, row_version: 0, deleted_at: null, purge_after: null },
      ]);
      expect(await q(`select count(*)::int as n from project_containers`)).toEqual([{ n: 0 }]);
      // The services' own role can use the new tables.
      for (const table of ["project_containers", "raw_folders", "raw_assignments", "project_file_media"]) {
        await database.runtime.pool.query(`delete from ${table} where false`);
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
      await database.drop();
    }
  }, 60_000);
});
