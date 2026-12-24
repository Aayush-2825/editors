/** Migration 0026 (P3-A2), from an empty database: what its checks and keys refuse. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let database: TestDatabase;
const q = (text: string, values: unknown[] = []) => database.runtime.pool.query(text, values);

beforeAll(async () => {
  database = await createTestDatabase("operations");
  await database.migrator.pool.query("insert into workspaces (id, name, slug) values ('a', 'A', 'a')");
  await database.migrator.pool.query("insert into users (id, name, email) values ('u', 'U', 'u@x.test')");
  await database.migrator.pool.query("insert into projects (id, workspace_id, name) values ('p', 'a', 'P')");
  await database.migrator.pool.query("insert into deliverables (id, workspace_id, project_id, name) values ('d', 'a', 'p', 'D')");
  await database.migrator.pool.query("insert into workflow_statuses (id, workspace_id, label, system_category) values ('s', 'a', 'Backlog', 'backlog')");
}, 90_000);
afterAll(() => database?.drop());

describe("soft delete", () => {
  it.each(["projects", "deliverables"])("%s: a deletion always says when it is removed for good", async (table) => {
    for (const set of ["deleted_at = now()", "purge_after = now()"]) {
      await expect(q(`update ${table} set ${set}`)).rejects.toMatchObject({ code: "23514", constraint: `${table}_deleted_check` });
    }
    await q(`update ${table} set deleted_at = now(), purge_after = now() + interval '30 days', deleted_by_id = 'u'`);
    await q(`update ${table} set deleted_at = null, purge_after = null, deleted_by_id = null`);
  });
});

describe("saved views", () => {
  const save = (scope: string, prefs: string) =>
    q("insert into user_view_preferences (workspace_id, user_id, scope, prefs) values ('a', 'u', $1, $2::jsonb)", [scope, prefs]);

  it("takes an object for a known list, once for a person", async () => {
    await save("tree", "{}");
    await expect(save("tree", "{}")).rejects.toMatchObject({ code: "23505" });
    await expect(save("hub_assets", "{}")).rejects.toMatchObject({ constraint: "user_view_preferences_scope_check" });
    await expect(save("raw", "[]")).rejects.toMatchObject({ constraint: "user_view_preferences_prefs_check" });
    await expect(save("raw", JSON.stringify({ big: randomUUID().repeat(200) }))).rejects.toMatchObject({ constraint: "user_view_preferences_prefs_check" });
  });
});

it("a workspace is in UTC until it says otherwise", async () => {
  expect((await q("select time_zone from workspaces where id = 'a'")).rows).toEqual([{ time_zone: "UTC" }]);
  await expect(q("update workspaces set time_zone = ''")).rejects.toMatchObject({ constraint: "workspaces_time_zone_check" });
});

it("one upload makes one task", async () => {
  const task = () =>
    q("insert into tasks (id, workspace_id, project_id, status_id, title, upload_session_id) values ($1, 'a', 'p', 's', 'T', 'upload')", [randomUUID()]);
  await task();
  await expect(task()).rejects.toMatchObject({ code: "23505", constraint: "tasks_ws_upload_session_key" });
});
