/**
 * Migration 0031 (P6-A) over a chat written before it: a database is migrated to 0030, given
 * rows the old schema allowed, and migrated on. Then the trigger that numbers messages is
 * held to its lock with plain SQL.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDatabase, MIGRATIONS_FOLDER } from "../src/maintenance.js";
import { createTestDatabase, waitForLockWaits, type TestDatabase } from "../src/test-databases.js";

let folder: string;
const databases: TestDatabase[] = [];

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

/** A database at 0030 with a workspace, two people and a project. */
async function at0030(label: string): Promise<TestDatabase> {
  const database = await createTestDatabase(label, { migrated: false });
  databases.push(database);
  await migrate(drizzle(database.migrator.pool), { migrationsFolder: folder });
  await database.migrator.pool.query(`
    INSERT INTO workspaces (id, name, slug) VALUES ('w', 'W', 'chat-ws');
    INSERT INTO users (id, name, email, email_verified) VALUES ('u1', 'A', 'a@x.test', true), ('u2', 'B', 'b@x.test', true);
    INSERT INTO clients (id, workspace_id, name) VALUES ('co', 'w', 'Co');
    INSERT INTO projects (id, workspace_id, name, client_id) VALUES ('p', 'w', 'P', NULL), ('pc', 'w', 'Theirs', 'co')`);
  return database;
}

beforeAll(async () => {
  folder = await migrationsUpTo(30);
}, 60_000);
afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  for (const database of databases) await database.drop();
});

describe("0031 over an older chat", () => {
  let database: TestDatabase;
  const rows = async <T>(text: string) => (await database.migrator.pool.query(text)).rows as T[];

  beforeAll(async () => {
    database = await at0030("chat_legacy");
    await database.migrator.pool.query(`
      INSERT INTO channels (id, workspace_id, kind, name, project_id, created_at) VALUES
        ('general', 'w', 'workspace', 'g', NULL, '2026-01-01'),
        ('cut', 'w', 'project', 'p', 'p', '2026-01-01'),
        ('mixed', 'w', 'workspace', 'm', 'p', '2026-01-01'),
        ('dm-old', 'w', 'dm', 'd', NULL, '2026-01-01'),
        ('dm-new', 'w', 'dm', 'd', NULL, '2026-01-02'),
        ('portal', 'w', 'client', 'c', 'pc', '2026-01-01');
      INSERT INTO channel_members (id, workspace_id, channel_id, user_id, last_read_at) VALUES
        ('m1', 'w', 'dm-old', 'u1', '2026-01-02T00:00:00Z'), ('m2', 'w', 'dm-old', 'u2', NULL),
        ('m3', 'w', 'dm-new', 'u1', NULL), ('m4', 'w', 'dm-new', 'u2', NULL);
      INSERT INTO messages (id, workspace_id, channel_id, author_user_id, body, created_at, attachments) VALUES
        ('b', 'w', 'dm-old', 'u1', 'two', '2026-01-01', '[{"kind":"link","title":"Brief","url":"http://x.test/brief"},{"kind":"video","title":"Cut","url":"http://x.test/cut"}]'),
        ('a', 'w', 'dm-old', 'u1', 'one', '2026-01-01', '[]'),
        ('z', 'w', 'dm-old', 'u2', 'three', '2026-01-03', '[]'),
        ('k', 'w', 'mixed', 'u1', 'in the mixed one', '2026-01-03', '[]'),
        ('y', 'w', 'general', 'u1', repeat('x', 4000), '2026-01-03', '[{"kind":"link","title":"No room","url":"http://x.test"}]')`);
    await migrateDatabase(database.urls.migrator);
  }, 120_000);

  it("numbers each channel by time and then id, and keeps every message", async () => {
    expect(await rows(`SELECT channel_id, id, seq::int FROM messages ORDER BY channel_id, seq`)).toEqual([
      { channel_id: "dm-old", id: "a", seq: 1 },
      { channel_id: "dm-old", id: "b", seq: 2 },
      { channel_id: "dm-old", id: "z", seq: 3 },
      { channel_id: "general", id: "y", seq: 1 },
      { channel_id: "mixed", id: "k", seq: 1 },
    ]);
  });

  it("carries the read marks over, and gives the newer of two direct messages the key", async () => {
    expect(await rows(`SELECT id, last_read_seq::int AS read FROM channel_members ORDER BY id`)).toEqual([
      { id: "m1", read: 2 },
      { id: "m2", read: 0 },
      { id: "m3", read: 0 },
      { id: "m4", read: 0 },
    ]);
    expect(await rows(`SELECT id, dm_key, last_seq::int AS last FROM channels WHERE kind = 'dm' ORDER BY id`)).toEqual([
      { id: "dm-new", dm_key: "u1,u2", last: 0 },
      { id: "dm-old", dm_key: null, last: 3 },
    ]);
  });

  it("keeps the titles of old attachments as text, where the message has room, and never a URL", async () => {
    const bodies = await rows<{ id: string; body: string; doc: string | null }>(
      `SELECT id, body, body_json #>> '{content,0,content,0,text}' AS doc FROM messages WHERE id IN ('b', 'y') ORDER BY id`,
    );
    expect(bodies).toEqual([
      { id: "b", body: "two\nBrief\nCut", doc: "two\nBrief\nCut" },
      { id: "y", body: "x".repeat(4000), doc: "x".repeat(4000) },
    ]);
  });

  it("narrows a workspace channel that had a project to that project's channel", async () => {
    expect(await rows(`SELECT kind, project_id FROM channels WHERE id = 'mixed'`)).toEqual([{ kind: "project", project_id: "p" }]);
  });

  it("gives a client channel the company its project is of, and no other channel one", async () => {
    expect(await rows(`SELECT id, client_id FROM channels WHERE client_id IS NOT NULL OR kind = 'client'`)).toEqual([{ id: "portal", client_id: "co" }]);
  });

  it("takes a new message in every channel, from a writer that knows no seq", async () => {
    for (const channel of ["general", "cut", "mixed", "dm-old", "dm-new"]) {
      await database.runtime.pool.query(
        `INSERT INTO messages (id, workspace_id, channel_id, author_user_id, body) VALUES ($1, 'w', $2, 'u1', 'new')`,
        [`new-${channel}`, channel],
      );
    }
    expect(await rows(`SELECT channel_id, seq::int FROM messages WHERE id LIKE 'new-%' ORDER BY channel_id`)).toEqual([
      { channel_id: "cut", seq: 1 },
      { channel_id: "dm-new", seq: 1 },
      { channel_id: "dm-old", seq: 4 },
      { channel_id: "general", seq: 2 },
      { channel_id: "mixed", seq: 2 },
    ]);
  });
});

describe("0031 on a channel it cannot place", () => {
  it.each([
    ["a project channel without a project", "('bad', 'w', 'project', 'p', NULL)"],
    ["a direct message with a project", "('bad', 'w', 'dm', 'd', 'p')"],
    ["a client channel without a project", "('bad', 'w', 'client', 'c', NULL)"],
    ["a client channel of a project with no company", "('bad', 'w', 'client', 'c', 'p')"],
  ])("stops before changing anything, and names %s", async (_label, row) => {
    const database = await at0030("chat_refused");
    await database.migrator.pool.query(`INSERT INTO channels (id, workspace_id, kind, name, project_id) VALUES ${row}`);
    const failed = await migrateDatabase(database.urls.migrator).then(
      () => null,
      (error: Error & { cause?: Error }) => error.cause?.message ?? error.message,
    );
    expect(failed).toMatch(/0031 preflight: 1 channel\(s\).*bad/);
    const { rows } = await database.migrator.pool.query(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'messages' AND column_name = 'seq'`,
    );
    expect(rows).toEqual([{ n: 0 }]);
  }, 60_000);
});

describe("the seq trigger", () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createTestDatabase("chat_seq");
    databases.push(database);
    await database.migrator.pool.query(`
      INSERT INTO workspaces (id, name, slug) VALUES ('w', 'W', 'seq-ws');
      INSERT INTO users (id, name, email, email_verified) VALUES ('u1', 'A', 'a@x.test', true);
      INSERT INTO channels (id, workspace_id, kind, name) VALUES ('c', 'w', 'workspace', 'g'), ('two', 'w', 'workspace', 'h')`);
  }, 60_000);

  const insert = (channel: string, id: string) =>
    [`INSERT INTO messages (id, workspace_id, channel_id, author_user_id, body) VALUES ($1, 'w', $2, 'u1', 'x') RETURNING seq::int`, [id, channel]] as const;

  it.each([
    ["COMMIT", 2],
    ["ROLLBACK", 1],
  ])("holds a second writer until the first ends with %s, and leaves no gap", async (end, expected) => {
    const channel = end === "COMMIT" ? "c" : "two";
    const [first, second] = [await database.runtime.pool.connect(), await database.runtime.pool.connect()];
    try {
      await first.query("BEGIN");
      expect((await first.query(...insert(channel, `first-${end}`))).rows).toEqual([{ seq: 1 }]);
      const waiting = second.query(...insert(channel, `second-${end}`));
      // Settled either way, so a failure is read below and not left unhandled.
      const settled = waiting.then((result) => result.rows, (error: Error) => error.message);
      await waitForLockWaits(database.runtime.pool, 1);
      await first.query(end);
      expect(await settled).toEqual([{ seq: expected }]);
    } finally {
      await first.query("ROLLBACK");
      first.release();
      second.release();
    }
  });

  it("numbers many writers at once, some of whom roll back, without a gap or a repeat", async () => {
    await database.migrator.pool.query(`INSERT INTO channels (id, workspace_id, kind, name) VALUES ('busy', 'w', 'workspace', 'b')`);
    await Promise.all(
      Array.from({ length: 40 }, async (_, at) => {
        const client = await database.runtime.pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(...insert("busy", `n${at}`));
          await client.query("SELECT pg_sleep(0.005)");
          await client.query(at % 4 === 0 ? "ROLLBACK" : "COMMIT");
        } finally {
          await client.query("ROLLBACK");
          client.release();
        }
      }),
    );
    const { rows } = await database.migrator.pool.query(`SELECT seq::int FROM messages WHERE channel_id = 'busy' ORDER BY seq`);
    expect(rows.map((row) => row.seq)).toEqual(Array.from({ length: 30 }, (_, at) => at + 1));
  });
});
