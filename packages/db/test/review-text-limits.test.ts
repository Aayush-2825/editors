/**
 * Migration 0021 (B3a): `review_requests.message` and `review_decisions.reason`
 * hold at most 2000 characters, the limit the API's Zod bodies already set.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let database: TestDatabase;
const ws = randomUUID();
const requestId = randomUUID();
const seatId = randomUUID();

const q = (text: string, values: unknown[] = []) => database.migrator.pool.query(text, values);
const runtime = (text: string, values: unknown[] = []) => database.runtime.pool.query(text, values);

/** A closed request by default, so it never meets the one-open-request index. */
const request = (id: string, message: string | null, status = "approved") =>
  runtime(
    `insert into review_requests (id, workspace_id, project_id, deliverable_id, version_id, stage, status, status_before, requested_by, message)
     values ($1, $2, 'project-a', 'deliverable-a', 'version-a', 'internal', $3, 'draft', 'ed', $4)`,
    [id, ws, status, message],
  );

const decision = (reason: string | null) =>
  runtime(
    `insert into review_decisions (id, workspace_id, request_id, reviewer_id, decision, reason, decided_by_kind, decided_by_id)
     values ($1, $2, $3, $4, 'approve', $5, 'member', 'ed')`,
    [randomUUID(), ws, requestId, seatId, reason],
  );

beforeAll(async () => {
  database = await createTestDatabase("review_text_limits");
  await q(`insert into workspaces (id, name, slug) values ($1, 'A', 'a-ws')`, [ws]);
  await q(`insert into users (id, name, email) values ('ed', 'Ed', 'ed@a.test')`);
  await q(`insert into projects (id, workspace_id, name) values ('project-a', $1, 'A')`, [ws]);
  await q(`insert into deliverables (id, workspace_id, project_id, name) values ('deliverable-a', $1, 'project-a', 'Cut')`, [ws]);
  await q(
    `insert into versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by)
     values ('version-a', $1, 'deliverable-a', 1, 'a/cut.mp4', 'ed')`,
    [ws],
  );
  await request(requestId, null, "open");
  await q(`insert into review_request_reviewers (id, workspace_id, request_id, user_id) values ($1, $2, $3, 'ed')`, [seatId, ws, requestId]);
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

describe("0021 review text limits", () => {
  it("refuses a request message longer than 2000 characters", async () => {
    await expect(request(randomUUID(), "x".repeat(2001))).rejects.toMatchObject({
      code: "23514",
      constraint: "review_requests_message_length_check",
    });
    await expect(request(randomUUID(), "x".repeat(2000))).resolves.toMatchObject({ rowCount: 1 });
  });

  it("refuses an update past the limit", async () => {
    await expect(runtime(`update review_requests set message = $1 where id = $2`, ["x".repeat(2001), requestId])).rejects.toMatchObject({
      code: "23514",
      constraint: "review_requests_message_length_check",
    });
  });

  it("refuses a decision reason longer than 2000 characters", async () => {
    await expect(decision("x".repeat(2001))).rejects.toMatchObject({
      code: "23514",
      constraint: "review_decisions_reason_length_check",
    });
    await expect(decision("x".repeat(2000))).resolves.toMatchObject({ rowCount: 1 });
  });
});
