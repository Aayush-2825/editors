/**
 * Migration 0032 over comments written before it: a database is migrated to 0031, given notes
 * of each kind, and migrated on. A note on a published version gets a company; the team's own do not.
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
  journal.entries = journal.entries.filter((entry) => entry.idx <= 31);
  await writeFile(journalPath, JSON.stringify(journal));

  database = await createTestDatabase("comment_company", { migrated: false });
  await migrate(drizzle(database.migrator.pool), { migrationsFolder: folder });
  // `pn` is of no company; `pc` is of `co`, and was `old` when `old`'s contact wrote.
  await database.migrator.pool.query(`
    INSERT INTO workspaces (id, name, slug) VALUES ('w', 'W', 'comment-ws');
    INSERT INTO users (id, name, email, email_verified) VALUES ('pm', 'P', 'p@x.test', true), ('them', 'T', 't@x.test', true);
    INSERT INTO clients (id, workspace_id, name) VALUES ('co', 'w', 'Co'), ('old', 'w', 'Old');
    INSERT INTO workspace_members (id, workspace_id, user_id, role, client_id) VALUES
      ('m-pm', 'w', 'pm', 'project_manager', NULL), ('m-them', 'w', 'them', 'client_reviewer', 'old');
    INSERT INTO projects (id, workspace_id, name, client_id) VALUES ('pc', 'w', 'Theirs', 'co'), ('pn', 'w', 'Ours', NULL);
    INSERT INTO deliverables (id, workspace_id, project_id, name) VALUES ('d', 'w', 'pc', 'D'), ('dn', 'w', 'pn', 'N');
    INSERT INTO versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by) VALUES
      ('v', 'w', 'd', 1, 'k', 'pm'), ('vn', 'w', 'dn', 1, 'k2', 'pm');
    INSERT INTO scripts (id, workspace_id, project_id, title, created_by_user_id) VALUES ('s', 'w', 'pc', 'S', 'pm');
    INSERT INTO script_versions (id, workspace_id, script_id, version_number, title, label, content, created_by_user_id) VALUES
      ('sv', 'w', 's', 1, 'S', 'One', '[]', 'pm');
    INSERT INTO comments (id, workspace_id, script_id, script_version_id, author_user_id, body, plain_text, audience) VALUES
      ('on-script', 'w', 's', 'sv', 'pm', '{}', 'x', 'client'),
      ('on-draft', 'w', 's', NULL, 'pm', '{}', 'x', 'internal');
    INSERT INTO comments (id, workspace_id, version_id, parent_id, author_user_id, body, plain_text, audience) VALUES
      ('team', 'w', 'v', NULL, 'pm', '{}', 'x', 'internal'),
      ('theirs', 'w', 'v', NULL, 'them', '{}', 'x', 'client'),
      ('answer', 'w', 'v', 'theirs', 'pm', '{}', 'x', 'client'),
      ('nobody', 'w', 'vn', NULL, 'pm', '{}', 'x', 'client')`);
  await migrateDatabase(database.urls.migrator);
}, 120_000);
afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  if (database) await database.drop();
});

describe("0032 over older comments", () => {
  it("gives a client's note their company, a reply its thread's, and any other the project's", async () => {
    const { rows } = await database.migrator.pool.query("SELECT id, client_id FROM comments ORDER BY id");
    expect(rows).toEqual([
      { id: "answer", client_id: "old" },
      { id: "nobody", client_id: null },
      { id: "on-draft", client_id: null },
      { id: "on-script", client_id: "co" },
      { id: "team", client_id: "co" },
      { id: "theirs", client_id: "old" },
    ]);
  });
});
