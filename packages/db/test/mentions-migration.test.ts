/**
 * Migration 0028 (P4-B1): who a comment names, the team's thread about a client's note,
 * and what the daily digest needs.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let database: TestDatabase;

const q = async (text: string, values: unknown[] = []) => (await database.migrator.pool.query(text, values)).rows;
/** As the services connect: `app_runtime`. */
const run = (text: string, values: unknown[] = []) => database.runtime.pool.query(text, values);
const refused = (work: Promise<unknown>, code: "23514" | "23503" | "23505", constraint: string) =>
  expect(work).rejects.toMatchObject({ code, constraint });

async function comment(over: { workspace?: string; about?: string; audience?: string } = {}) {
  const id = randomUUID();
  const workspace = over.workspace ?? "a";
  await run(
    `insert into comments (id, workspace_id, version_id, author_user_id, body, plain_text, audience, about_comment_id)
     values ($1, $2, $3, 'u1', '{"type":"doc"}', 'note', $4, $5)`,
    [id, workspace, `v-${workspace}`, over.audience ?? "internal", over.about ?? null],
  );
  return id;
}
const mention = (commentId: string, userId = "u2", workspace = "a") =>
  run(`insert into comment_mentions (workspace_id, comment_id, user_id) values ($1, $2, $3)`, [workspace, commentId, userId]);
const mentions = async (commentId: string) => (await q(`select user_id from comment_mentions where comment_id = $1`, [commentId])).length;

beforeAll(async () => {
  database = await createTestDatabase("mentions_migration");
  await q(`insert into users (id, name, email) values ('u1', 'Asha', 'asha@a.test'), ('u2', 'Ben', 'ben@a.test'), ('u3', 'Cy', 'cy@a.test')`);
  for (const ws of ["a", "b"]) {
    await q(`insert into workspaces (id, name, slug) values ($1, $1, $1)`, [ws]);
    await q(`insert into projects (id, workspace_id, name) values ($1, $2, 'P')`, [`p-${ws}`, ws]);
    await q(`insert into deliverables (id, workspace_id, project_id, name) values ($1, $2, $3, 'D')`, [`d-${ws}`, ws, `p-${ws}`]);
    await q(`insert into versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by) values ($1, $2, $3, 1, 'k', 'u1')`, [`v-${ws}`, ws, `d-${ws}`]);
  }
}, 120_000);
afterAll(async () => database?.drop());

describe("comment_mentions", () => {
  it("names a person once, on a comment of the same workspace", async () => {
    const id = await comment();
    await mention(id);
    await refused(mention(id), "23505", "comment_mentions_comment_id_user_id_pk");
    await refused(mention(id, "u1", "b"), "23503", "comment_mentions_ws_comment_fk");
    await refused(mention(id, "nobody"), "23503", "comment_mentions_user_id_users_id_fk");
  });

  it("goes with its comment and with the account", async () => {
    const id = await comment();
    await mention(id, "u3");
    await mention(id, "u2");
    await q(`delete from users where id = 'u3'`);
    expect(await mentions(id)).toBe(1);
    await q(`delete from comments where id = $1`, [id]);
    expect(await mentions(id)).toBe(0);
  });

  it("has an index for what one person was named in", async () => {
    const [index] = await q(`select indexdef from pg_indexes where indexname = 'comment_mentions_ws_user_created_idx'`);
    expect(index?.indexdef).toContain("(workspace_id, user_id, created_at)");
  });
});

describe("a thread about a note", () => {
  it("is the team's, in the same workspace, and one at a time", async () => {
    const note = await comment({ audience: "client" });
    await refused(comment({ about: note, audience: "client" }), "23514", "comments_about_internal_check");
    await refused(comment({ about: note, workspace: "b" }), "23503", "comments_ws_about_fk");
    const thread = await comment({ about: note });
    await refused(comment({ about: note }), "23505", "comments_ws_about_uidx");
    // A deleted thread leaves room for the next.
    await q(`update comments set deleted_at = now() where id = $1`, [thread]);
    await comment({ about: note });
  });
});

describe("the digest's columns", () => {
  it("takes a time zone of 1 to 64 characters and the day last sent", async () => {
    await q(`insert into notification_preferences (id, workspace_id, user_id, time_zone, digest_sent_for, unsubscribe_token) values ('np1', 'a', 'u1', 'Asia/Kolkata', '2026-12-27', 'token')`);
    for (const zone of ["", "x".repeat(65)]) {
      await refused(run(`update notification_preferences set time_zone = $1 where id = 'np1'`, [zone]), "23514", "notification_preferences_time_zone_check");
    }
  });
});
