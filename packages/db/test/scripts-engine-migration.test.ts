/**
 * Migration 0027 (P4-A): scripts that can be versioned, shared by name and reviewed.
 * A database is migrated to 0026 and given old rows, then the rest.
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
const refused = (work: Promise<unknown>, code: "23514" | "23503" | "23505" | "23502", constraint?: string) =>
  expect(work).rejects.toMatchObject(constraint ? { code, constraint } : { code });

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
  script_id: "s-a",
  author_user_id: "u1",
  body: JSON.stringify({ type: "doc" }),
  plain_text: "note",
  audience: "internal",
  ...over,
});
const request = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  workspace_id: "a",
  project_id: "p-a",
  stage: "internal",
  status_before: "draft",
  requested_by: "u1",
  ...over,
});
const ofScript = (over: Record<string, unknown> = {}) =>
  request({ subject_kind: "script_version", script_id: "s-a", script_version_id: "sv-a1", ...over });
const ofVideo = (over: Record<string, unknown> = {}) => request({ deliverable_id: "d-a", version_id: "v-a", ...over });

beforeAll(async () => {
  folder = await migrationsUpTo(26);
  database = await createTestDatabase("scripts_engine", { migrated: false });
  await migrate(drizzle(database.migrator.pool), { migrationsFolder: folder });

  await q(`insert into users (id, name, email) values ('u1', 'Asha', 'asha@a.test'), ('u2', 'Ben', 'ben@a.test'), ('u-left', 'Gone', 'gone@a.test')`);
  for (const ws of ["a", "b"]) {
    await q(`insert into workspaces (id, name, slug) values ($1, $1, $1)`, [ws]);
    await q(`insert into projects (id, workspace_id, name) values ($1, $2, 'P')`, [`p-${ws}`, ws]);
    await q(`insert into workflow_statuses (id, workspace_id, label, system_category) values ($1, $2, 'S', 'backlog')`, [`st-${ws}`, ws]);
    await q(`insert into tasks (id, workspace_id, project_id, status_id, title) values ($1, $2, $3, $4, 'T')`, [`t-${ws}`, ws, `p-${ws}`, `st-${ws}`]);
    await q(`insert into deliverables (id, workspace_id, project_id, name) values ($1, $2, $3, 'D')`, [`d-${ws}`, ws, `p-${ws}`]);
    await q(`insert into versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by) values ($1, $2, $3, 1, 'k', 'u1')`, [`v-${ws}`, ws, `d-${ws}`]);
  }
  await q(`insert into workspace_members (id, workspace_id, user_id, role) values ('m1', 'a', 'u1', 'agency_owner'), ('m2', 'a', 'u2', 'editor'), ('m3', 'b', 'u1', 'editor')`);
  // Old rows. `u-left` left the workspace, `nobody` never was, and `u2` is named twice.
  await q(`insert into scripts (id, workspace_id, project_id, title, visibility, allowed_user_ids) values
    ('s-a', 'a', 'p-a', 'A', 'restricted', '["u2", "u2", "u-left", "nobody"]'), ('s-a2', 'a', 'p-a', 'A2', 'workspace', '[]'), ('s-b', 'b', 'p-b', 'B', 'workspace', '[]')`);
  // Two saves raced and both became v2, before a v3.
  await q(`insert into script_versions (id, workspace_id, script_id, version_number, label, plain_text, created_at) values
    ('sv-a1', 'a', 's-a', 1, 'one', 'one', '2026-01-01'), ('sv-a2', 'a', 's-a', 2, 'two', 'two', '2026-01-02'),
    ('sv-a3', 'a', 's-a', 2, 'also two', 'three', '2026-01-03'), ('sv-a4', 'a', 's-a', 3, 'three', 'four', '2026-01-04'),
    ('sv-x1', 'a', 's-a2', 1, 'one', '', '2026-01-01'), ('sv-x2', 'a', 's-a2', 5, 'five', '', '2026-01-02'), ('sv-b1', 'b', 's-b', 1, 'one', '', '2026-01-01')`);
  await q(`insert into script_comments (id, workspace_id, script_id, block_id, author_user_id, body) values ('sc1', 'a', 's-a', 'b1', 'u1', 'old')`);
  await insertOldRequest();

  await migrateDatabase(database.urls.migrator, () => undefined);
}, 120_000);

const oldRequest = randomUUID();
const insertOldRequest = () =>
  q(`insert into review_requests (id, workspace_id, project_id, deliverable_id, version_id, stage, status, status_before, requested_by)
     values ($1, 'a', 'p-a', 'd-a', 'v-a', 'internal', 'changes_requested', 'draft', 'u1')`, [oldRequest]);

afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  await database?.drop();
  // A drop waits for a checkpoint, which is slow while other suites write to the same server.
}, 60_000);

describe("old rows", () => {
  it("versions that raced are numbered again in the order they were made; others keep their numbers", async () => {
    const rows = await q("select id, version_number from script_versions order by script_id, version_number");
    expect(rows.map((r) => [r.id, r.version_number])).toEqual([
      ["sv-a1", 1], ["sv-a2", 2], ["sv-a3", 3], ["sv-a4", 4], ["sv-x1", 1], ["sv-x2", 5], ["sv-b1", 1],
    ]);
  });

  it("a version is called what its script is called, and one made from now on has to say", async () => {
    const rows = await q("select v.id, v.title from script_versions v order by v.id");
    expect(rows.map((r) => [r.id, r.title])).toEqual([
      ["sv-a1", "A"], ["sv-a2", "A"], ["sv-a3", "A"], ["sv-a4", "A"], ["sv-b1", "B"], ["sv-x1", "A2"], ["sv-x2", "A2"],
    ]);
    const version = { id: randomUUID(), workspace_id: "a", script_id: "s-a", version_number: 20, label: "v" };
    await expect(insert("script_versions", version)).rejects.toMatchObject({ code: "23502", column: "title" });
    // Renaming the script leaves them as they are.
    await q("update scripts set title = 'Renamed' where id = 's-b'");
    expect(await q("select title from script_versions where id = 'sv-b1'")).toEqual([{ title: "B" }]);
  });

  it("the people named on a script become rows, once each, and only members", async () => {
    expect(await q("select workspace_id, script_id, user_id from script_members")).toEqual([{ workspace_id: "a", script_id: "s-a", user_id: "u2" }]);
    // The old list stays until a later migration drops it.
    expect((await q("select allowed_user_ids from scripts where id = 's-a'"))[0]?.allowed_user_ids).toHaveLength(4);
  });

  it("old requests are about videos, old versions are hidden drafts, and comments wait for the worker", async () => {
    expect(await q("select subject_kind, script_id, script_version_id from review_requests where id = $1", [oldRequest])).toEqual([
      { subject_kind: "version", script_id: null, script_version_id: null },
    ]);
    expect(await q("select distinct review_status, is_client_visible, client_download_enabled, content, row_version, event_seq from script_versions")).toEqual([
      { review_status: "draft", is_client_visible: false, client_download_enabled: false, content: null, row_version: 0, event_seq: 0 },
    ]);
    expect(await q("select production_status, deleted_at, archived_at, row_version from scripts where id = 's-a'")).toEqual([
      { production_status: "idea", deleted_at: null, archived_at: null, row_version: 0 },
    ]);
    expect(await q("select id from script_comments")).toHaveLength(1);
    expect(await q("select id from comments")).toEqual([]);
  });
});

describe("scripts and their versions", () => {
  it("bounds what a script says about itself", async () => {
    const set = (column: string, value: unknown) => database.runtime.pool.query(`update scripts set ${column} = $1 where id = 's-a'`, [value]);
    await refused(set("production_status", "filmed"), "23514", "scripts_production_status_check");
    for (const [seconds, ok] of [[0, false], [1, true], [36_000, true], [36_001, false], [null, true]] as const) {
      if (ok) await set("target_duration_seconds", seconds);
      else await refused(set("target_duration_seconds", seconds), "23514", "scripts_target_duration_check");
    }
    await set("hook", "x".repeat(300));
    await refused(set("hook", "x".repeat(301)), "23514", "scripts_hook_check");
    await set("target_platform", "x".repeat(60));
    await refused(set("target_platform", "x".repeat(61)), "23514", "scripts_target_platform_check");
  });

  it("keeps the document as bytes", async () => {
    const bytes = Buffer.from([0, 1, 255, 128]);
    await database.runtime.pool.query("update scripts set yjs_state_bin = $1 where id = 's-a'", [bytes]);
    expect((await q("select yjs_state_bin from scripts where id = 's-a'"))[0]?.yjs_state_bin).toEqual(bytes);
  });

  it("a number is given once per script, and a status is one of the six", async () => {
    const version = (over: Record<string, unknown>) => insert("script_versions", { id: randomUUID(), workspace_id: "a", script_id: "s-a", label: "v", title: "A", ...over });
    await refused(version({ version_number: 4 }), "23505", "script_versions_script_number_key");
    await refused(version({ version_number: 9, review_status: "filmed" }), "23514", "script_versions_review_status_check");
  });

  it("only a member of this workspace is named on its script, and leaving takes them off", async () => {
    const add = (user: string) => insert("script_members", { workspace_id: "a", script_id: "s-a2", user_id: user });
    await refused(add("u-left"), "23503", "script_members_ws_user_fk");
    await refused(insert("script_members", { workspace_id: "b", script_id: "s-a2", user_id: "u1" }), "23503", "script_members_ws_script_fk");
    await add("u2");
    await refused(add("u2"), "23505");
    await q("insert into users (id, name, email) values ('u3', 'Cy', 'cy@a.test')");
    await q("insert into workspace_members (id, workspace_id, user_id, role) values ('m4', 'a', 'u3', 'editor')");
    await add("u3");
    await q("delete from workspace_members where id = 'm4'");
    expect(await q("select user_id from script_members where script_id = 's-a2'")).toEqual([{ user_id: "u2" }]);
  });

  it("a template's name is taken whatever its case, per workspace", async () => {
    const template = (workspace: string, name: string) =>
      insert("script_templates", { id: randomUUID(), workspace_id: workspace, name, content: "[]" });
    await template("a", "Short ad");
    await template("b", "Short ad");
    await refused(template("a", "SHORT AD"), "23505", "script_templates_name_uidx");
    await refused(template("a", " "), "23514", "script_templates_name_check");
    await refused(insert("script_templates", { id: randomUUID(), workspace_id: "a", name: "Object", content: "{}" }), "23514", "script_templates_content_check");
  });

  it("a block is linked to a task of its own workspace, once", async () => {
    const link = (task: string, block = "b1") => insert("script_block_tasks", { workspace_id: "a", script_id: "s-a", block_id: block, task_id: task });
    await link("t-a");
    await refused(link("t-a"), "23505");
    await refused(link("t-b"), "23503", "script_block_tasks_ws_task_fk");
    await refused(link("t-a", ""), "23514", "script_block_tasks_block_check");
  });
});

describe("a review request names one subject", () => {
  it("exactly the columns of its kind", async () => {
    for (const row of [
      request(),
      ofVideo({ script_id: "s-a", script_version_id: "sv-a1" }),
      ofVideo({ subject_kind: "script_version" }),
      ofVideo({ version_id: null }),
      ofScript({ subject_kind: "version" }),
      ofScript({ script_id: null }),
      ofScript({ script_version_id: null }),
      ofScript({ deliverable_id: "d-a" }),
    ]) {
      await refused(insert("review_requests", row), "23514", "rr_subject_check");
    }
    await refused(insert("review_requests", ofScript({ subject_kind: "canvas" })), "23514");
    await insert("review_requests", ofVideo({ status: "cancelled" }));
  });

  it("the version is the script's, and the script the project's, in this workspace", async () => {
    await refused(insert("review_requests", ofScript({ script_version_id: "sv-x1" })), "23503", "rr_script_version_consistent");
    await q("insert into projects (id, workspace_id, name) values ('p-a2', 'a', 'P2') on conflict do nothing");
    await refused(insert("review_requests", ofScript({ project_id: "p-a2" })), "23503", "rr_script_project_consistent");
    await refused(insert("review_requests", ofScript({ script_id: "s-b", script_version_id: "sv-b1" })), "23503");
  });

  it("one open request per script version; a reviewed script keeps its project and its versions", async () => {
    await insert("review_requests", ofScript());
    await refused(insert("review_requests", ofScript()), "23505", "rr_one_open_per_script_version");
    await insert("review_requests", ofScript({ script_version_id: "sv-a2" }));
    await insert("review_requests", ofScript({ status: "approved" }));
    const run = (text: string) => database.runtime.pool.query(text);
    await refused(run("update scripts set project_id = 'p-a2' where id = 's-a'"), "23503", "rr_script_project_consistent");
    await refused(run("delete from script_versions where id = 'sv-a1'"), "23503", "rr_script_version_consistent");
    await refused(run("delete from scripts where id = 's-a'"), "23503");
  });
});

describe("a comment on a script", () => {
  it("hangs on one thing, and a block or a version only with its script", async () => {
    await insert("comments", comment());
    await insert("comments", comment({ script_block_id: "b1" }));
    await insert("comments", comment({ script_version_id: "sv-a1", script_block_id: "b1" }));
    for (const over of [
      { version_id: "v-a" },
      { task_id: "t-a" },
      { script_id: null },
      { script_id: null, version_id: "v-a", script_block_id: "b1" },
      { script_id: null, task_id: "t-a", script_version_id: "sv-a1" },
      { frame: 3 },
      { script_block_id: "" },
    ]) {
      await refused(insert("comments", comment(over)), "23514", "comments_subject_check");
    }
    await refused(insert("comments", comment({ script_version_id: "sv-x1" })), "23503", "comments_ws_script_version_fk");
    await refused(insert("comments", comment({ script_id: "s-b" })), "23503", "comments_ws_script_fk");
  });

  it("the client's are about a published version, never the draft", async () => {
    await insert("comments", comment({ audience: "client", script_version_id: "sv-a1" }));
    await refused(insert("comments", comment({ audience: "client" })), "23514", "comments_client_subject_check");
  });

  it("a reply stays on its script", async () => {
    const parent = await insert("comments", comment());
    await insert("comments", comment({ parent_id: parent.id }));
    await refused(insert("comments", comment({ script_id: "s-a2", parent_id: parent.id })), "23503", "comments_ws_script_parent_fk");
  });
});

describe("a link to a script", () => {
  const link = (over: Record<string, unknown>) =>
    insert("share_links", { id: randomUUID(), workspace_id: "a", token_hash: randomUUID(), scope_type: "script", script_id: "s-a", ...over });

  it("names the script and nothing else; no other link names one", async () => {
    await link({});
    for (const over of [
      { script_id: null },
      { project_id: "p-a" },
      { deliverable_id: "d-a" },
      { folder_name: "Cuts" },
      { scope_type: "deliverable", deliverable_id: "d-a" },
      { scope_type: "project", project_id: "p-a" },
      { scope_type: "folder", project_id: "p-a", folder_name: "Cuts" },
    ]) {
      await refused(link(over), "23514", "share_links_scope_check");
    }
    await refused(link({ script_id: "s-b" }), "23503", "share_links_ws_script_fk");
  });
});

it("a workspace can still be removed with everything in it", async () => {
  await database.migrator.pool.query("delete from workspaces where id = 'a'");
  expect(await q("select id from scripts where workspace_id = 'a'")).toEqual([]);
});
