/**
 * Migration 0024 (P2-A): comments on tasks, the guest's name kept on what they
 * wrote, a session tied to its link's identity, and what the Inbox needs to
 * group. A database is migrated to 0023 and given old rows, then the rest.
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
const [anna, ghost, otherLink, request, seatMember, seatGuest, seatGone] = Array.from({ length: 7 }, () => randomUUID()) as [
  string, string, string, string, string, string, string,
];

const q = async (text: string, values: unknown[] = []) => (await database.migrator.pool.query(text, values)).rows;
/** As the services connect: `app_runtime`. */
const insert = async (table: string, values: Record<string, unknown>) => {
  const names = Object.keys(values);
  const { rows } = await database.runtime.pool.query(
    `insert into ${table} (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")}) returning *`,
    Object.values(values),
  );
  return rows[0] as Record<string, unknown>;
};
const refused = (work: Promise<unknown>, code: "23514" | "23503" | "23505", constraint: string) =>
  expect(work).rejects.toMatchObject({ code, constraint });

async function migrationsUpTo(lastIdx: number): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "codec-migrations-"));
  await cp(MIGRATIONS_FOLDER, dir, { recursive: true });
  const journalPath = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((entry) => entry.idx <= lastIdx);
  await writeFile(journalPath, JSON.stringify(journal));
  return dir;
}

const comment = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  workspace_id: "a",
  version_id: "v-a",
  author_user_id: "u1",
  body: JSON.stringify({ type: "doc" }),
  plain_text: "note",
  audience: "internal",
  ...over,
});
const onTask = (over: Record<string, unknown> = {}) => comment({ version_id: null, task_id: "t-a", ...over });
const byGuest = { author_user_id: null, guest_identity_id: anna, audience: "client" };

beforeAll(async () => {
  folder = await migrationsUpTo(23);
  database = await createTestDatabase("review_sharing", { migrated: false });
  await migrate(drizzle(database.migrator.pool), { migrationsFolder: folder });

  await q(`insert into users (id, name, email) values ('u1', 'Asha', 'asha@a.test'), ('u2', 'Ben', 'ben@a.test')`);
  for (const ws of ["a", "b"]) {
    await q(`insert into workspaces (id, name, slug) values ($1, $1, $1)`, [ws]);
    await q(`insert into projects (id, workspace_id, name) values ($1, $2, 'P')`, [`p-${ws}`, ws]);
    await q(`insert into workflow_statuses (id, workspace_id, label, system_category) values ($1, $2, 'S', 'backlog')`, [`s-${ws}`, ws]);
    for (const n of ws === "a" ? ["", "2"] : [""]) {
      await q(`insert into tasks (id, workspace_id, project_id, status_id, title) values ($1, $2, $3, $4, 'T')`, [`t-${ws}${n}`, ws, `p-${ws}`, `s-${ws}`]);
    }
    await q(`insert into deliverables (id, workspace_id, project_id, name) values ($1, $2, $3, 'D')`, [`d-${ws}`, ws, `p-${ws}`]);
    await q(
      `insert into versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by) values ($1, $2, $3, 1, 'k', 'u1')`,
      [`v-${ws}`, ws, `d-${ws}`],
    );
  }
  for (const id of ["link-1", "link-2"]) {
    await q(`insert into share_links (id, workspace_id, token_hash, scope_type, project_id) values ($1, 'a', $1, 'project', 'p-a')`, [id]);
  }
  // Nothing bounded an identity's name before 0024: one is far too long.
  for (const [id, link, name] of [[anna, "link-1", "Anna"], [ghost, "link-1", "x".repeat(140)], [otherLink, "link-2", "Omar"]]) {
    await q(
      `insert into guest_identities (id, workspace_id, share_link_id, email, display_name) values ($1, 'a', $2, $3, $4)`,
      [id, link, `${id}@nimbus.test`, name],
    );
  }
  const old = (id: string, author: string, guest: string | null) =>
    q(
      `insert into comments (id, workspace_id, version_id, ${guest ? "guest_identity_id" : "author_user_id"}, body, plain_text, audience)
       values ($1, 'a', 'v-a', $2, '{}', 'old', 'client')`,
      [id, guest ?? author],
    );
  await old("c-staff", "u1", null);
  await old("c-anna", "", anna);
  await old("c-long", "", ghost);

  await q(
    `insert into review_requests (id, workspace_id, project_id, deliverable_id, version_id, stage, rule, status_before, requested_by)
     values ($1, 'a', 'p-a', 'd-a', 'v-a', 'client', 'all', 'internal_approved', 'u1')`,
    [request],
  );
  const decide = async (seat: string, column: string, who: string, kind: string, decidedBy: string) => {
    await q(`insert into review_request_reviewers (id, workspace_id, request_id, ${column}, state) values ($1, 'a', $2, $3, 'approved')`, [seat, request, who]);
    await q(
      `insert into review_decisions (id, workspace_id, request_id, reviewer_id, decision, decided_by_kind, decided_by_id) values ($1, 'a', $2, $1, 'approve', $3, $4)`,
      [seat, request, kind, decidedBy],
    );
  };
  await decide(seatMember, "user_id", "u1", "member", "u1");
  await decide(seatGuest, "guest_email", "anna@nimbus.test", "guest", anna);
  // No key holds `decided_by_id`, so an old one may name an identity that is gone.
  await decide(seatGone, "guest_email", "gone@nimbus.test", "guest", randomUUID());

  await migrateDatabase(database.urls.migrator, () => undefined);
}, 120_000);

afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  await database?.drop();
});

describe("0024 on existing data", () => {
  it("copies the name shown today onto old guest comments, and leaves staff's empty", async () => {
    expect(await q(`select id, guest_name, version_id, task_id from comments where id like 'c-%' order by id`)).toEqual([
      { id: "c-anna", guest_name: "Anna", version_id: "v-a", task_id: null },
      { id: "c-long", guest_name: "x".repeat(100), version_id: "v-a", task_id: null },
      { id: "c-staff", guest_name: null, version_id: "v-a", task_id: null },
    ]);
  });

  it("does the same for old decisions, with a plain word where the identity is gone", async () => {
    const rows = await q(`select id, guest_name from review_decisions`);
    expect(Object.fromEntries(rows.map((row) => [row.id, row.guest_name]))).toEqual({
      [seatMember]: null,
      [seatGuest]: "Anna",
      [seatGone]: "Guest",
    });
  });
});

describe("0024 comments", () => {
  it("lets the runtime role comment on a version or on a task", async () => {
    expect(await insert("comments", comment({ frame: 4 }))).toMatchObject({ version_id: "v-a", task_id: null, frame: 4 });
    expect(await insert("comments", onTask())).toMatchObject({ version_id: null, task_id: "t-a", frame: null });
  });

  it.each([
    ["no subject", comment({ version_id: null }), "comments_subject_check"],
    ["two subjects", comment({ task_id: "t-a" }), "comments_subject_check"],
    ["a frame on a task", onTask({ frame: 1 }), "comments_subject_check"],
    ["an end frame on a task", onTask({ frame_end: 1 }), "comments_subject_check"],
    ["a client note on a task", onTask({ audience: "client" }), "comments_client_subject_check"],
    ["a guest without a name", comment(byGuest), "comments_guest_name_check"],
    ["a name on a member's comment", comment({ guest_name: "Anna" }), "comments_guest_name_check"],
    ["an empty guest name", comment({ ...byGuest, guest_name: "" }), "comments_guest_name_check"],
    ["a guest name over 100 characters", comment({ ...byGuest, guest_name: "x".repeat(101) }), "comments_guest_name_check"],
  ])("refuses %s", (_what, values, constraint) => refused(insert("comments", values), "23514", constraint));

  it("keeps a reply on its parent's subject and in its workspace", async () => {
    const onVersion = (await insert("comments", comment())).id;
    const task = (await insert("comments", onTask())).id;
    await insert("comments", comment({ parent_id: onVersion }));
    await insert("comments", onTask({ parent_id: task }));

    await refused(insert("comments", comment({ parent_id: task })), "23503", "comments_ws_parent_fk");
    await refused(insert("comments", onTask({ parent_id: onVersion })), "23503", "comments_ws_task_parent_fk");
    await refused(insert("comments", onTask({ parent_id: task, task_id: "t-a2" })), "23503", "comments_ws_task_parent_fk");
    await refused(insert("comments", onTask({ task_id: "t-b" })), "23503", "comments_ws_task_fk");
  });

  it("goes with its task, thread and all", async () => {
    const parent = (await insert("comments", onTask({ task_id: "t-a2" }))).id;
    await insert("comments", onTask({ task_id: "t-a2", parent_id: parent }));
    await q(`delete from tasks where id = 't-a2'`);
    expect(await q(`select count(*)::int as n from comments where task_id = 't-a2'`)).toEqual([{ n: 0 }]);
  });
});

describe("0024 review decisions", () => {
  it.each([
    ["a guest's without a name", "guest", null],
    ["a member's with one", "member", "Anna"],
    ["a name over 100 characters", "guest", "x".repeat(101)],
  ])("refuses %s", async (_what, kind, guestName) => {
    const seat = randomUUID();
    await insert("review_request_reviewers", { id: seat, workspace_id: "a", request_id: request, guest_email: `${seat}@nimbus.test`, state: "approved" });
    const values = { id: seat, workspace_id: "a", request_id: request, reviewer_id: seat, decision: "approve", decided_by_kind: kind, decided_by_id: anna };
    await refused(insert("review_decisions", { ...values, guest_name: guestName }), "23514", "rd_guest_name_check");
    await insert("review_decisions", { ...values, decided_by_kind: "guest", guest_name: "Anna" });
  });
});

describe("0024 guest sessions", () => {
  const session = (over: Record<string, unknown> = {}) =>
    insert("guest_sessions", {
      id: randomUUID(),
      workspace_id: "a",
      share_link_id: "link-1",
      guest_identity_id: anna,
      display_name: "Anna",
      token_hash: randomBytes(32).toString("hex"),
      created_at: "2026-01-01T00:00:00Z",
      expires_at: "2026-01-08T00:00:00Z",
      ...over,
    });

  it("belongs to an identity of its own link", async () => {
    await session();
    await refused(session({ guest_identity_id: otherLink }), "23503", "guest_sessions_ws_link_identity_fk");
    expect(await q(`select 1 from pg_constraint where conname = 'guest_sessions_ws_guest_identity_fk'`)).toEqual([]);
  });

  it("never counts fewer than no codes sent", () => refused(session({ otp_sends: -1 }), "23514", "guest_sessions_otp_sends_check"));
});

describe("0024 Inbox and mail", () => {
  const item = (over: Record<string, unknown> = {}) =>
    insert("notifications", { id: randomUUID(), workspace_id: "a", user_id: "u1", type: "delivered", title: "T", body: "B", ...over });

  it("folds a row only into another of the same person", async () => {
    const head = await item();
    const other = await item({ user_id: "u2" });
    expect(await item({ grouped_into_id: head.id })).toMatchObject({ grouped_into_id: head.id });
    await refused(item({ grouped_into_id: other.id }), "23503", "notifications_grouped_into_fk");
    const id = randomUUID();
    await refused(item({ id, grouped_into_id: id }), "23514", "notifications_not_into_itself");
  });

  const mail = (over: Record<string, unknown> = {}) =>
    insert("email_deliveries", { id: randomUUID(), workspace_id: "a", recipient_kind: "email", recipient: "anna@nimbus.test", template: "guest_code", ...over });

  it("keeps a code's mail without an event, any number of them, and no other mail so", async () => {
    await mail({ share_link_id: "link-1" });
    await mail({ share_link_id: "link-1" });
    await refused(mail({ template: "review_requested" }), "23514", "email_deliveries_event_check");
    await refused(mail({ share_link_id: "link-none" }), "23503", "email_deliveries_ws_share_link_fk");
  });
});
