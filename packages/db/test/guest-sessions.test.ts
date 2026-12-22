/**
 * Migration 0022 (B6a): `guest_sessions`, and `share_links.passcode_algo`
 * filled in for links made before it. A database is migrated to 0021 and given
 * old links, then migrated the rest of the way.
 */
import { randomBytes, randomUUID } from "node:crypto";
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
const identity = randomUUID();
const identityB = randomUUID();

const q = (text: string, values: unknown[] = []) => database.migrator.pool.query(text, values);

async function migrationsUpTo(lastIdx: number): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "codec-migrations-"));
  await cp(MIGRATIONS_FOLDER, dir, { recursive: true });
  const journalPath = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((entry) => entry.idx <= lastIdx);
  await writeFile(journalPath, JSON.stringify(journal));
  return dir;
}

const row = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  workspace_id: "a",
  share_link_id: "link-open",
  guest_identity_id: identity,
  display_name: "Chef",
  token_hash: randomBytes(32).toString("hex"),
  created_at: "2026-01-01T00:00:00Z",
  expires_at: "2026-01-08T00:00:00Z",
  ...over,
});

/** As the services connect: `app_runtime`. */
const insert = (over: Record<string, unknown> = {}) => {
  const values = row(over);
  const names = Object.keys(values);
  return database.runtime.pool.query(
    `insert into guest_sessions (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")}) returning *`,
    Object.values(values),
  );
};

beforeAll(async () => {
  folder = await migrationsUpTo(21);
  database = await createTestDatabase("guest_sessions", { migrated: false });
  await migrate(drizzle(database.migrator.pool), { migrationsFolder: folder });

  for (const ws of ["a", "b"]) {
    await q(`insert into workspaces (id, name, slug) values ($1, $1, $1)`, [ws]);
    await q(`insert into projects (id, workspace_id, name) values ($1, $2, 'P')`, [`project-${ws}`, ws]);
  }
  const link = (id: string, ws: string, passcodeHash: string | null) =>
    q(
      `insert into share_links (id, workspace_id, token_hash, scope_type, project_id, passcode_hash) values ($1, $2, $1, 'project', $3, $4)`,
      [id, ws, `project-${ws}`, passcodeHash],
    );
  await link("link-open", "a", null);
  await link("link-locked", "a", "old-sha256-hash");
  await link("link-b", "b", null);
  for (const [id, ws, linkId] of [[identity, "a", "link-open"], [identityB, "b", "link-b"]]) {
    await q(
      `insert into guest_identities (id, workspace_id, share_link_id, email, display_name) values ($1, $2, $3, 'chef@nimbus.test', 'Chef')`,
      [id, ws, linkId],
    );
  }

  await migrateDatabase(database.urls.migrator, () => undefined);
}, 120_000);

afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  await database?.drop();
});

describe("0022 passcode algorithm", () => {
  it("names the old algorithm on links with a passcode and nothing on the rest", async () => {
    const { rows } = await q(`select id, passcode_hash, passcode_algo from share_links order by id`);
    expect(rows).toEqual([
      { id: "link-b", passcode_hash: null, passcode_algo: null },
      { id: "link-locked", passcode_hash: "old-sha256-hash", passcode_algo: "sha256" },
      { id: "link-open", passcode_hash: null, passcode_algo: null },
    ]);
  });

  it.each([
    ["an unknown algorithm", "link-locked", "passcode_algo = 'md5'"],
    ["a hash without an algorithm", "link-locked", "passcode_algo = null"],
    ["an algorithm without a hash", "link-open", "passcode_algo = 'argon2id'"],
  ])("refuses %s", async (_what, id, set) => {
    await expect(q(`update share_links set ${set} where id = $1`, [id])).rejects.toMatchObject({
      code: "23514",
      constraint: "share_links_passcode_algo_check",
    });
  });
});

describe("0022 guest sessions", () => {
  it("lets the runtime role write one, unverified and without a code", async () => {
    const { rows } = await insert();
    expect(rows[0]).toMatchObject({
      verified_at: null,
      otp_hash: null,
      otp_expires_at: null,
      otp_attempts: 0,
      otp_last_sent_at: null,
      otp_sends: 0,
      revoked_at: null,
      last_seen_at: null,
    });
  });

  it.each([
    ["a non-UUID id", { id: "s1" }, "guest_sessions_id_uuid_check"],
    ["an empty name", { display_name: "" }, "guest_sessions_display_name_length_check"],
    ["a name over 100 characters", { display_name: "x".repeat(101) }, "guest_sessions_display_name_length_check"],
    ["six attempts", { otp_attempts: 6 }, "guest_sessions_otp_attempts_check"],
    ["negative attempts", { otp_attempts: -1 }, "guest_sessions_otp_attempts_check"],
    ["a code without an expiry", { otp_hash: "h" }, "guest_sessions_otp_pair_check"],
    ["an expiry without a code", { otp_expires_at: "2026-01-01T00:10:00Z" }, "guest_sessions_otp_pair_check"],
    ["more than seven days", { expires_at: "2026-01-08T00:00:01Z" }, "guest_sessions_expiry_check"],
  ])("refuses %s", async (_what, over, constraint) => {
    await expect(insert(over)).rejects.toMatchObject({ code: "23514", constraint });
  });

  it("refuses a link or identity of another workspace, and a repeated token", async () => {
    await expect(insert({ share_link_id: "link-b" })).rejects.toMatchObject({
      code: "23503",
      constraint: "guest_sessions_ws_share_link_fk",
    });
    await expect(insert({ guest_identity_id: identityB })).rejects.toMatchObject({
      code: "23503",
      constraint: "guest_sessions_ws_guest_identity_fk",
    });
    await insert({ token_hash: "same" });
    await expect(insert({ token_hash: "same" })).rejects.toMatchObject({
      code: "23505",
      constraint: "guest_sessions_token_hash_unique",
    });
  });

  it("goes with its link", async () => {
    await insert();
    await q(`delete from share_links where id = 'link-open'`);
    expect((await q(`select count(*)::int as n from guest_sessions`)).rows).toEqual([{ n: 0 }]);
  });
});
