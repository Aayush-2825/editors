/**
 * Migration 0017 (A8): the A7a outbox rows are carried into the §7.2 table and
 * nothing is lost. A database is migrated to 0016, given old-shape rows, then
 * migrated to the end.
 */
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDatabase, MIGRATIONS_FOLDER } from "../src/maintenance.js";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let folder: string;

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

async function databaseAt0016(label: string): Promise<TestDatabase> {
  const database = await createTestDatabase(label, { migrated: false });
  await migrate(drizzle(database.migrator.pool), { migrationsFolder: folder });
  return database;
}

beforeAll(async () => {
  folder = await migrationsUpTo(16);
});

afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
});

describe("0017 outbox carry-over", () => {
  let database: TestDatabase;
  const ws = randomUUID();
  const versionId = randomUUID();
  const pendingId = randomUUID();

  beforeAll(async () => {
    database = await databaseAt0016("outbox_carry");
    const q = (text: string, values: unknown[] = []) => database.migrator.pool.query(text, values);
    await q(`insert into workspaces (id, name, slug) values ($1, 'Starship', 'starship')`, [ws]);
    await q(`insert into users (id, name, email) values ('ed', 'Ed', 'ed@starship.test')`);
    await q(`insert into projects (id, workspace_id, name) values ('p', $1, 'Spring')`, [ws]);
    await q(`insert into deliverables (id, workspace_id, project_id, name) values ('d', $1, 'p', 'Hero')`, [ws]);
    await q(
      `insert into versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by, event_seq)
       values ($1, $2, 'd', 1, 'k', 'ed', 3)`,
      [versionId, ws],
    );
    const payload = (id: string) =>
      JSON.stringify({ workspaceId: ws, assetId: "d", versionId: id, originalObjectKey: "k", previewPrefix: "x/" });
    await q(
      `insert into outbox_events (id, workspace_id, event_type, idempotency_key, payload, created_at)
       values ($1, $2, 'version.transcode_requested', $3, $4, now() - interval '2 minutes')`,
      [pendingId, ws, `transcode:${versionId}`, payload(versionId)],
    );
    await q(
      `insert into outbox_events (id, workspace_id, event_type, idempotency_key, payload, processed_at, created_at)
       values ('old-done', $1, 'version.transcode_requested', 'transcode:gone', $2, now(), now() - interval '3 minutes')`,
      [ws, payload("gone")],
    );
    await q(
      `insert into outbox_events (id, workspace_id, event_type, idempotency_key, payload, processed_at, created_at)
       values ('script-1', $1, 'script.converted_to_project', 'convert-key', $2, now(), now() - interval '1 minute')`,
      [ws, JSON.stringify({ scriptId: "s1", projectId: "p", tasksCreated: 2 })],
    );
    await migrateDatabase(database.urls.migrator);
  }, 120_000);

  afterAll(async () => {
    await database?.drop();
  });

  it("keeps every row, in order, with the old ones published and the pending request pending", async () => {
    const { rows } = await database.migrator.pool.query(
      `select id::text, type, aggregate_type, aggregate_id, aggregate_seq, status, attempts, payload, published_at
         from outbox_events order by id`,
    );
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.type)).toEqual([
      "version.transcode_requested",
      "version.transcode_requested",
      "script.converted_to_project",
    ]);
    const [done, pending, script] = rows;
    expect(done).toMatchObject({ status: "published", aggregate_type: "version", aggregate_id: "gone", aggregate_seq: 0 });
    expect(done.payload).toMatchObject({ legacyId: "old-done", legacyIdempotencyKey: "transcode:gone" });
    expect(done.published_at).not.toBeNull();
    expect(pending).toMatchObject({ status: "pending", attempts: 0, aggregate_type: "version", aggregate_id: versionId, aggregate_seq: 3 });
    // A pending payload reaches the transcode queue unchanged.
    expect(Object.keys(pending.payload).sort()).toEqual(
      ["assetId", "originalObjectKey", "previewPrefix", "versionId", "workspaceId"],
    );
    expect(script).toMatchObject({ status: "published", aggregate_type: "script", aggregate_id: "s1" });
    expect(script.payload).toMatchObject({ projectId: "p", legacyIdempotencyKey: "convert-key" });
  });

  it("drops the old table and leaves the new ones", async () => {
    const { rows } = await database.migrator.pool.query<{ name: string | null }>(
      `select to_regclass('public.outbox_events_a7a')::text as name
       union all select to_regclass('public.processed_events')::text
       union all select to_regclass('public.email_deliveries')::text`,
    );
    expect(rows.map((row) => row.name)).toEqual([null, "processed_events", "email_deliveries"]);
  });
});

describe("0017 refuses to drop work", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await databaseAt0016("outbox_refuse");
  }, 120_000);

  afterAll(async () => {
    await database?.drop();
  });

  it("stops when an unprocessed event of another type is waiting, and changes nothing", async () => {
    const ws = randomUUID();
    await database.migrator.pool.query(`insert into workspaces (id, name, slug) values ($1, 'W', 'w')`, [ws]);
    await database.migrator.pool.query(
      `insert into outbox_events (id, workspace_id, event_type, idempotency_key, payload)
       values ('x', $1, 'something.else', 'k', '{}')`,
      [ws],
    );
    await expect(migrateDatabase(database.urls.migrator)).rejects.toThrow();
    const { rows } = await database.migrator.pool.query(
      `select to_regclass('public.outbox_events_a7a')::text as renamed, count(*)::int as kept
         from outbox_events where event_type = 'something.else'`,
    );
    expect(rows[0]).toEqual({ renamed: null, kept: 1 });
  });
});
