/**
 * Migration 0020 (B2c): `project_access_requests`, one pending request per
 * person per project, tied to a project of the same workspace.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let database: TestDatabase;
const wsA = randomUUID();
const wsB = randomUUID();

const q = (text: string, values: unknown[] = []) => database.migrator.pool.query(text, values);

const insert = (over: Partial<{ id: string; workspace: string; project: string; user: string; status: string }> = {}) => {
  const row = { id: randomUUID(), workspace: wsA, project: "project-a", user: "ed", status: "pending", ...over };
  return database.runtime.pool.query(
    `insert into project_access_requests (id, workspace_id, project_id, user_id, status) values ($1, $2, $3, $4, $5)
     returning row_version, event_seq, message, decided_by, decided_at`,
    [row.id, row.workspace, row.project, row.user, row.status],
  );
};

beforeAll(async () => {
  database = await createTestDatabase("access_requests");
  await q(`insert into workspaces (id, name, slug) values ($1, 'A', 'a-ws'), ($2, 'B', 'b-ws')`, [wsA, wsB]);
  await q(`insert into users (id, name, email) values ('ed', 'Ed', 'ed@a.test'), ('flo', 'Flo', 'flo@a.test')`);
  await q(`insert into projects (id, workspace_id, name) values ('project-a', $1, 'A'), ('project-b', $2, 'B')`, [wsA, wsB]);
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

describe("0020 project access requests", () => {
  it("lets the runtime role write one pending request with its defaults", async () => {
    const { rows } = await insert();
    expect(rows[0]).toEqual({ row_version: 0, event_seq: 0, message: null, decided_by: null, decided_at: null });
  });

  it("refuses a second pending request for the same person and project", async () => {
    await expect(insert()).rejects.toMatchObject({
      code: "23505",
      constraint: "project_access_requests_pending_uidx",
    });
  });

  it("keeps decided requests beside a pending one, and another person's", async () => {
    await insert({ status: "declined" });
    await insert({ status: "approved" });
    await insert({ user: "flo" });
    const { rows } = await q(`select count(*)::int as n from project_access_requests`);
    expect(rows[0]).toEqual({ n: 4 });
  });

  it("refuses a project of another workspace, an unknown status and a non-UUID id", async () => {
    await expect(insert({ project: "project-b", user: "flo" })).rejects.toMatchObject({
      code: "23503",
      constraint: "project_access_requests_ws_project_fk",
    });
    await expect(insert({ user: "flo", status: "cancelled" })).rejects.toMatchObject({ code: "23514" });
    await expect(insert({ id: "one", user: "flo", status: "declined" })).rejects.toMatchObject({ code: "23514" });
  });

  it("refuses a message longer than 500 characters", async () => {
    const write = (message: string) =>
      database.runtime.pool.query(
        `insert into project_access_requests (id, workspace_id, project_id, user_id, message, status)
         values ($1, $2, 'project-a', 'flo', $3, 'declined')`,
        [randomUUID(), wsA, message],
      );
    await expect(write("x".repeat(501))).rejects.toMatchObject({
      code: "23514",
      constraint: "project_access_requests_message_length_check",
    });
    await expect(write("x".repeat(500))).resolves.toMatchObject({ rowCount: 1 });
  });

  it("goes with its project", async () => {
    await q(`delete from projects where id = 'project-a'`);
    const { rows } = await q(`select count(*)::int as n from project_access_requests`);
    expect(rows[0]).toEqual({ n: 0 });
  });
});
