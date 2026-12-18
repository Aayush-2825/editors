/**
 * Migration 0019 (A9.1): one pending invitation per address per workspace.
 * A database is migrated to 0018 and given duplicate pending rows; the
 * migration cancels the older ones (status only, nothing deleted), reports how
 * many it found, and the partial unique index then holds.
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
let database: TestDatabase;
const notices: string[] = [];
const wsA = randomUUID();
const wsB = randomUUID();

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

const q = (text: string, values: unknown[] = []) => database.migrator.pool.query(text, values);

function invite(id: string, workspace: string, email: string, status: string, createdAt: string) {
  return q(
    `insert into invitations (id, workspace_id, email, role, status, expires_at, inviter_id, created_at)
     values ($1, $2, $3, 'editor', $4, now() + interval '7 days', 'owner', $5)`,
    [id, workspace, email, status, createdAt],
  );
}

beforeAll(async () => {
  folder = await migrationsUpTo(18);
  database = await createTestDatabase("invite_pending", { migrated: false });
  await migrate(drizzle(database.migrator.pool), { migrationsFolder: folder });

  await q(`insert into workspaces (id, name, slug) values ($1, 'A', 'a-ws'), ($2, 'B', 'b-ws')`, [wsA, wsB]);
  await q(`insert into users (id, name, email) values ('owner', 'Owner', 'owner@a.test')`);
  // Three pending rows for one address (two letter cases): the newest stays.
  await invite("dup-old", wsA, "Ed@Studio.test", "pending", "2026-01-01T00:00:00Z");
  await invite("dup-mid", wsA, "ed@studio.test", "pending", "2026-01-02T00:00:00Z");
  await invite("dup-new", wsA, "ED@studio.test", "pending", "2026-01-03T00:00:00Z");
  // Another address with one pending row beside settled rows: untouched.
  await invite("solo-pending", wsA, "sam@studio.test", "pending", "2026-01-04T00:00:00Z");
  await invite("solo-accepted", wsA, "sam@studio.test", "accepted", "2026-01-01T00:00:00Z");
  await invite("solo-canceled", wsA, "sam@studio.test", "canceled", "2026-01-02T00:00:00Z");
  // The same address in another workspace is a different address.
  await invite("other-ws", wsB, "ed@studio.test", "pending", "2026-01-01T00:00:00Z");

  await migrateDatabase(database.urls.migrator, (message) => notices.push(message));
}, 120_000);

afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  await database?.drop();
});

describe("0019 one pending invitation per address", () => {
  it("cancels the older duplicates, keeps the newest pending, and deletes nothing", async () => {
    const { rows } = await q(`select id, status from invitations order by id`);
    expect(rows).toEqual([
      { id: "dup-mid", status: "canceled" },
      { id: "dup-new", status: "pending" },
      { id: "dup-old", status: "canceled" },
      { id: "other-ws", status: "pending" },
      { id: "solo-accepted", status: "accepted" },
      { id: "solo-canceled", status: "canceled" },
      { id: "solo-pending", status: "pending" },
    ]);
  });

  it("reports how many duplicates it found", () => {
    expect(notices.filter((message) => message.includes("duplicate pending invitation"))).toEqual([
      "0019: canceled 2 older duplicate pending invitation(s)",
    ]);
  });

  it("refuses a second pending row for the same address, whatever its letter case", async () => {
    await expect(invite("late", wsA, "SAM@Studio.test", "pending", "2026-02-01T00:00:00Z")).rejects.toMatchObject({
      code: "23505",
      constraint: "invitations_pending_workspace_email_uidx",
    });
  });

  it("allows settled rows beside a pending one, and a pending row in another workspace", async () => {
    await invite("later-canceled", wsA, "sam@studio.test", "canceled", "2026-02-01T00:00:00Z");
    await invite("later-accepted", wsA, "sam@studio.test", "accepted", "2026-02-02T00:00:00Z");
    const { rows } = await q(`select count(*)::int as n from invitations where lower(email) = 'ed@studio.test' and status = 'pending'`);
    expect(rows[0]).toEqual({ n: 2 });
  });
});
