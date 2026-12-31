/**
 * Migration 0035 over requests and publications written before it: a database is migrated to
 * 0034, given some of each, and migrated on.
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

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "codec-migrations-"));
  await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
  const journalPath = path.join(folder, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 34);
  await writeFile(journalPath, JSON.stringify(journal));

  database = await createTestDatabase("request_company", { migrated: false });
  await migrate(drizzle(database.migrator.pool), { migrationsFolder: folder });
  // `pc` is of `co` now, and was `old` when `old`'s contact was seated; `pn` is of no company.
  await database.migrator.pool.query(`
    INSERT INTO workspaces (id, name, slug) VALUES ('w', 'W', 'request-ws');
    INSERT INTO users (id, name, email, email_verified) VALUES ('pm', 'P', 'p@x.test', true), ('them', 'T', 't@x.test', true);
    INSERT INTO clients (id, workspace_id, name) VALUES ('co', 'w', 'Co'), ('old', 'w', 'Old');
    INSERT INTO workspace_members (id, workspace_id, user_id, role, client_id) VALUES
      ('m-pm', 'w', 'pm', 'project_manager', NULL), ('m-them', 'w', 'them', 'client_reviewer', 'old');
    INSERT INTO projects (id, workspace_id, name, client_id) VALUES ('pc', 'w', 'Theirs', 'co'), ('pn', 'w', 'Ours', NULL);
    INSERT INTO deliverables (id, workspace_id, project_id, name) VALUES ('d', 'w', 'pc', 'D'), ('dn', 'w', 'pn', 'N');
    INSERT INTO versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by) VALUES
      ('v1', 'w', 'd', 1, 'k1', 'pm'), ('v2', 'w', 'd', 2, 'k2', 'pm'), ('vn', 'w', 'dn', 1, 'k3', 'pm');
    INSERT INTO review_requests (id, workspace_id, project_id, deliverable_id, version_id, stage, status, status_before, requested_by) VALUES
      ('${id(1)}', 'w', 'pc', 'd', 'v1', 'client', 'open', 'internal_approved', 'pm'),
      ('${id(2)}', 'w', 'pc', 'd', 'v2', 'client', 'open', 'internal_approved', 'pm'),
      ('${id(3)}', 'w', 'pn', 'dn', 'vn', 'client', 'open', 'internal_approved', 'pm');
    INSERT INTO review_request_reviewers (id, workspace_id, request_id, user_id) VALUES ('${id(4)}', 'w', '${id(1)}', 'them');
    INSERT INTO canvases (id, workspace_id, project_id) VALUES ('${id(5)}', 'w', 'pc');
    INSERT INTO canvas_publications (id, workspace_id, project_id, canvas_id, number, published_by_id) VALUES
      ('${id(6)}', 'w', 'pc', '${id(5)}', 1, 'pm')`);
  await migrateDatabase(database.urls.migrator);
}, 120_000);
afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  if (database) await database.drop();
});

describe("0035 over older rows", () => {
  it("gives a request its seated client's company, and any other the project's", async () => {
    const { rows } = await database.migrator.pool.query("SELECT client_id FROM review_requests ORDER BY id");
    expect(rows.map((row) => row.client_id)).toEqual(["old", "co", null]);
  });

  it("gives a publication the project's company", async () => {
    const { rows } = await database.migrator.pool.query("SELECT client_id FROM canvas_publications");
    expect(rows).toEqual([{ client_id: "co" }]);
  });
});
