/** Migration P5-A storyboards: what the database alone refuses, and what it clears. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let database: TestDatabase;
const ids = { board: randomUUID(), other: randomUUID(), frame: randomUUID(), version: randomUUID(), image: randomUUID() };
const run = (text: string, values: unknown[] = []) => database.migrator.pool.query(text, values);
const asRuntime = (text: string) => database.runtime.pool.query(text);

beforeAll(async () => {
  database = await createTestDatabase("storyboards");
  await run("INSERT INTO users (id, name, email) VALUES ('u', 'U', 'u@example.test')");
  await run("INSERT INTO workspaces (id, name, slug) VALUES ('w', 'W', 'w'), ('x', 'X', 'x')");
  await run("INSERT INTO projects (id, workspace_id, name) VALUES ('p', 'w', 'P'), ('q', 'w', 'Q')");
  await run("INSERT INTO deliverables (id, workspace_id, project_id, name) VALUES ('d', 'w', 'p', 'D'), ('e', 'w', 'q', 'E')");
  for (const board of [ids.board, ids.other]) {
    await run("INSERT INTO storyboards (id, workspace_id, project_id, title) VALUES ($1, 'w', 'p', 'B')", [board]);
  }
  await run("INSERT INTO storyboard_images (id, workspace_id, storyboard_id, original_object_key, status, size_bytes, uploaded_by_id) VALUES ($1, 'w', $2, 'k', 'uploading', 1, 'u')", [ids.image, ids.board]);
  await run("INSERT INTO storyboard_frames (id, workspace_id, storyboard_id, position, deliverable_id, image_id) VALUES ($1, 'w', $2, 'a0', 'd', $3)", [ids.frame, ids.board, ids.image]);
  await run("INSERT INTO storyboard_versions (id, workspace_id, storyboard_id, version_number, title, aspect_ratio, label, published_by_id) VALUES ($1, 'w', $2, 1, 'B', '16:9', 'v1', 'u')", [ids.version, ids.board]);
  await run("INSERT INTO storyboard_version_frames (workspace_id, storyboard_id, storyboard_version_id, frame_id, image_id, ordinal, shot_number, caption) VALUES ('w', $1, $2, $3, $4, 0, '', '')", [ids.board, ids.version, ids.frame, ids.image]);
  await run("UPDATE deliverables SET name = name");
}, 90_000);
afterAll(async () => {
  await database?.drop();
});

describe("storyboard tables", () => {
  const comment = (columns: Record<string, unknown>) => {
    const row = { id: randomUUID(), workspace_id: "w", author_user_id: "u", body: "{}", plain_text: "t", audience: "internal", ...columns };
    const names = Object.keys(row);
    return run(`INSERT INTO comments (${names.join(", ")}) VALUES (${names.map((_, at) => `$${at + 1}`).join(", ")})`, Object.values(row));
  };

  it("refuses a comment with two subjects, a frame without a board, and a client comment on the live board", async () => {
    await expect(comment({ storyboard_id: ids.board, task_id: "t" })).rejects.toThrow(/comments_subject_check/);
    await expect(comment({ storyboard_frame_id: ids.frame })).rejects.toThrow(/comments_subject_check/);
    await expect(comment({ storyboard_id: ids.board, audience: "client" })).rejects.toThrow(/comments_client_subject_check/);
    await expect(comment({ storyboard_id: ids.other, storyboard_frame_id: ids.frame })).rejects.toThrow(/comments_ws_storyboard_frame_fk/);
    await expect(comment({ storyboard_id: ids.other, storyboard_version_id: ids.version })).rejects.toThrow(/comments_ws_storyboard_version_fk/);
  });

  it("refuses a reply that crosses boards", async () => {
    const parent = randomUUID();
    await comment({ id: parent, storyboard_id: ids.board });
    await expect(comment({ storyboard_id: ids.other, parent_id: parent })).rejects.toThrow(/comments_ws_storyboard_parent_fk/);
  });

  it.each([
    ["rr_subject_check", { subject_kind: "storyboard_version", storyboard_id: "BOARD" }],
    ["rr_subject_check", { subject_kind: "script_version", storyboard_id: "BOARD", storyboard_version_id: "VERSION" }],
    ["rr_storyboard_project_consistent", { subject_kind: "storyboard_version", storyboard_id: "BOARD", storyboard_version_id: "VERSION", project_id: "q" }],
  ])("refuses a review request that breaks %s", async (constraint, columns) => {
    const given = Object.fromEntries(Object.entries(columns).map(([key, value]) => [key, value === "BOARD" ? ids.board : value === "VERSION" ? ids.version : value]));
    const row = { id: randomUUID(), workspace_id: "w", project_id: "p", stage: "internal", status: "open", status_before: "draft", requested_by: "u", ...given };
    const names = Object.keys(row);
    await expect(run(`INSERT INTO review_requests (${names.join(", ")}) VALUES (${names.map((_, at) => `$${at + 1}`).join(", ")})`, Object.values(row))).rejects.toThrow(constraint);
  });

  it("holds a board to its own project's video and versions", async () => {
    await expect(run("UPDATE storyboards SET deliverable_id = 'e' WHERE id = $1", [ids.board])).rejects.toThrow(/storyboards_ws_deliverable_fk/);
    await expect(run("UPDATE storyboards SET current_version_id = $1 WHERE id = $2", [ids.version, ids.other])).rejects.toThrow(/storyboards_current_version_fk/);
  });

  it("keeps a published frame, and never rewrites it", async () => {
    await expect(run("DELETE FROM storyboard_frames WHERE id = $1", [ids.frame])).rejects.toThrow(/storyboard_version_frames_ws_frame_fk/);
    await expect(asRuntime("UPDATE storyboard_version_frames SET caption = 'x'")).rejects.toThrow(/permission denied/);
  });

  it("drops a frame's link with its video, and everything with its project", async () => {
    await run("DELETE FROM deliverables WHERE id = 'd'");
    expect((await run("SELECT deliverable_id, storyboard_id FROM storyboard_frames WHERE id = $1", [ids.frame])).rows).toEqual([{ deliverable_id: null, storyboard_id: ids.board }]);
    const script = randomUUID();
    await run("INSERT INTO scripts (id, workspace_id, project_id, title, created_by_user_id) VALUES ($1, 'w', 'p', 'S', 'u')", [script]);
    await run("UPDATE storyboard_frames SET script_id = $1, script_block_id = 'b1' WHERE id = $2", [script, ids.frame]);
    await run("DELETE FROM scripts WHERE id = $1", [script]);
    expect((await run("SELECT script_id, script_block_id FROM storyboard_frames WHERE id = $1", [ids.frame])).rows).toEqual([{ script_id: null, script_block_id: null }]);
    await run("DELETE FROM projects WHERE id = 'p'");
    expect((await run("SELECT count(*)::int AS left FROM storyboard_version_frames")).rows).toEqual([{ left: 0 }]);
  });
});
