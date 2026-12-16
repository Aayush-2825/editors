/**
 * Invariant 14 in the database: `app_runtime` can append ledger rows but never
 * change or remove them, and no foreign key can do it on its behalf (A8, 0017).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let database: TestDatabase;
const ws = randomUUID();
const ids = {
  editor: randomUUID(),
  pm: randomUUID(),
  project: randomUUID(),
  task: randomUUID(),
  status: randomUUID(),
  deliverable: randomUUID(),
  version: randomUUID(),
  request: randomUUID(),
  entry: randomUUID(),
};

const runtime = (text: string, values: unknown[] = []) => database.runtime.pool.query(text, values);
const migrator = (text: string, values: unknown[] = []) => database.migrator.pool.query(text, values);
const FK_VIOLATION = expect.objectContaining({ code: "23503" });

beforeAll(async () => {
  database = await createTestDatabase("ledger_append_only");
  await migrator(`insert into workspaces (id, name, slug) values ($1, 'Starship', 'starship')`, [ws]);
  await migrator(`insert into users (id, name, email) values ($1, 'Ed', 'ed@l.test'), ($2, 'Priya', 'pm@l.test')`, [
    ids.editor,
    ids.pm,
  ]);
  await migrator(`insert into projects (id, workspace_id, name) values ($1, $2, 'Spring')`, [ids.project, ws]);
  await migrator(
    `insert into workflow_statuses (id, workspace_id, label, system_category, position) values ($1, $2, 'Approved', 'approved', 0)`,
    [ids.status, ws],
  );
  await migrator(`insert into tasks (id, workspace_id, project_id, status_id, title, position) values ($1, $2, $3, $4, 'Hero', 'a0')`, [
    ids.task,
    ws,
    ids.project,
    ids.status,
  ]);
  await migrator(`insert into deliverables (id, workspace_id, project_id, task_id, name) values ($1, $2, $3, $4, 'Hero')`, [
    ids.deliverable,
    ws,
    ids.project,
    ids.task,
  ]);
  await migrator(
    `insert into versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by, processing_status)
     values ($1, $2, $3, 1, 'k', $4, 'ready')`,
    [ids.version, ws, ids.deliverable, ids.editor],
  );
  await migrator(
    `insert into review_requests (id, workspace_id, project_id, deliverable_id, version_id, stage, rule, is_final, status, requested_by, status_before)
     values ($1, $2, $3, $4, $5, 'internal', 'any', true, 'approved', $6, 'draft')`,
    [ids.request, ws, ids.project, ids.deliverable, ids.version, ids.pm],
  );
  await runtime(
    `insert into editor_ledger_entries
       (id, workspace_id, editor_user_id, project_id, task_id, deliverable_id, review_request_id,
        entry_type, accrual_mode, amount_cents, currency, note, created_by_id)
     values ($1, $2, $3, $4, $5, $6, $7, 'earning', 'per_deliverable', 5000, 'USD', 'Final approval', $8)`,
    [ids.entry, ws, ids.editor, ids.project, ids.task, ids.deliverable, ids.request, ids.pm],
  );
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

describe("editor_ledger_entries is append-only for app_runtime", () => {
  it("refuses UPDATE and DELETE", async () => {
    await expect(runtime(`update editor_ledger_entries set amount_cents = 1 where id = $1`, [ids.entry])).rejects.toThrow(
      /permission denied/,
    );
    await expect(runtime(`delete from editor_ledger_entries where id = $1`, [ids.entry])).rejects.toThrow(/permission denied/);
  });

  it("allows a second earning for the deliverable only as a no-op (ON CONFLICT DO NOTHING needs no UPDATE)", async () => {
    const result = await runtime(
      `insert into editor_ledger_entries
         (id, workspace_id, editor_user_id, deliverable_id, entry_type, accrual_mode, amount_cents, currency, note)
       values ($1, $2, $3, $4, 'earning', 'per_deliverable', 9999, 'USD', 'again')
       on conflict (workspace_id, deliverable_id) where entry_type = 'earning' and accrual_mode = 'per_deliverable'
       do nothing returning id`,
      [randomUUID(), ws, ids.editor, ids.deliverable],
    );
    expect(result.rowCount).toBe(0);
    const { rows } = await runtime(`select count(*)::int as n from editor_ledger_entries where deliverable_id = $1`, [ids.deliverable]);
    expect(rows[0].n).toBe(1);
  });
});

describe("no foreign key deletes or rewrites a ledger row", () => {
  // Even the schema owner cannot remove what a ledger row references; each
  // statement fails and leaves the entry as it was.
  it.each([
    ["the review request", `delete from review_requests where id = $1`, () => ids.request],
    ["the deliverable", `delete from deliverables where id = $1`, () => ids.deliverable],
    ["the task", `delete from tasks where id = $1`, () => ids.task],
    ["the project", `delete from projects where id = $1`, () => ids.project],
    ["the editor", `delete from users where id = $1`, () => ids.editor],
    ["the creator", `delete from users where id = $1`, () => ids.pm],
    ["the workspace", `delete from workspaces where id = $1`, () => ws],
  ])("deleting %s fails", async (_label, statement, id) => {
    await expect(migrator(statement, [id()])).rejects.toEqual(FK_VIOLATION);
    const { rows } = await migrator(`select amount_cents, project_id, task_id, created_by_id from editor_ledger_entries where id = $1`, [
      ids.entry,
    ]);
    expect(rows[0]).toEqual({ amount_cents: 5000, project_id: ids.project, task_id: ids.task, created_by_id: ids.pm });
  });

  it("every foreign key on the table is NO ACTION", async () => {
    const { rows } = await migrator(
      `select conname, confdeltype from pg_constraint where conrelid = 'editor_ledger_entries'::regclass and contype = 'f'`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row.confdeltype !== "a")).toEqual([]);
  });
});
