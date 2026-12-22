/**
 * A comment belongs to a version or to a task (0024). One on a task is the
 * team's: always internal, without a frame, and only written by staff.
 */
import { auditLogs, comments, createRepository, eq, generateId, tasks } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness, world } from "../test/reviews-harness.js";
import { createComment } from "./commands/comments.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

const repo = () => createRepository(handle.db).systemScope("a", "test");
const staff = () => ({ kind: "staff" as const, userId: ids.editor, mayChooseAudience: true });
const onTask = (id: string, over: { parentId?: string } = {}) =>
  createComment(repo(), { subject: { kind: "task", id }, author: staff(), body: "Use the wide take", ...over });
const onVersion = (id: string, over: { parentId?: string } = {}) =>
  createComment(repo(), { subject: { kind: "version", id }, author: staff(), body: "Trim it", frame: 12, requestedAudience: "client", ...over });
const refusal = (work: Promise<unknown>) =>
  work.then(() => "done", (error: { statusCode?: number; code?: string }) => [error.statusCode, error.code]);

describe("comments on a task", () => {
  it("are internal, on the task alone, whatever the writer may choose elsewhere", async () => {
    const w = await world();
    const { comment } = await onTask(w.taskId);
    expect(comment).toMatchObject({
      workspaceId: "a", taskId: w.taskId, versionId: null, audience: "internal", frame: null, authorUserId: ids.editor, guestName: null, plainText: "Use the wide take",
    });
    const reply = await onTask(w.taskId, { parentId: comment.id });
    expect(reply.comment).toMatchObject({ parentId: comment.id, audience: "internal" });
    expect(await refusal(onTask(w.taskId, { parentId: reply.comment.id }))).toEqual([422, "REPLY_DEPTH"]);
  });

  it("answer only a comment of the same subject", async () => {
    const [w, other] = [await world(), await world()];
    const [task, version] = [await onTask(w.taskId), await onVersion(w.versionId)];
    expect(version.comment).toMatchObject({ versionId: w.versionId, taskId: null, audience: "client", frame: 12 });
    expect(await refusal(onTask(w.taskId, { parentId: version.comment.id }))).toEqual([404, "COMMENT_NOT_FOUND"]);
    expect(await refusal(onTask(other.taskId, { parentId: task.comment.id }))).toEqual([404, "COMMENT_NOT_FOUND"]);
    expect(await refusal(onVersion(w.versionId, { parentId: task.comment.id }))).toEqual([404, "COMMENT_NOT_FOUND"]);
  });

  it("never show in the comments of the task's video, inside or outside", async () => {
    const w = await world();
    await onTask(w.taskId);
    await onVersion(w.versionId);
    for (const who of ["pm", "editor", "client"] as const) {
      const listed = await as(who, "GET", `/videos/versions/${w.versionId}/comments`);
      expect(listed.statusCode, who).toBe(200);
      expect(listed.body, who).toContain("Trim it");
      expect(listed.body, who).not.toContain("Use the wide take");
    }
  });

  it("are resolved by the team, with an audit row that names the task, and are unknown to a client", async () => {
    const w = await world();
    const { comment } = await onTask(w.taskId);
    const resolved = await as("pm", "POST", `/comments/${comment.id}/resolve`);
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect(json(resolved).comment).toMatchObject({ id: comment.id, versionId: null, audience: "internal", author: { name: "editor" } });
    const [audit] = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, comment.id));
    expect(audit).toMatchObject({ action: "comment.resolved", metadata: { taskId: w.taskId } });
    expect((await as("client", "POST", `/comments/${comment.id}/reopen`)).statusCode).toBe(404);
    expect((await as("editor2", "POST", `/comments/${comment.id}/reopen`)).statusCode).toBe(404);
    expect((await as("writer", "POST", `/comments/${generateId()}/reopen`)).statusCode).toBe(404);
  });

  it("go with their task", async () => {
    const taskId = generateId();
    const w = await world();
    const [row] = await handle.db.select().from(tasks).where(eq(tasks.id, w.taskId));
    await handle.db.insert(tasks).values({ ...row!, id: taskId, title: "Short lived" });
    const { comment } = await onTask(taskId);
    expect((await as("pm", "DELETE", `/tasks/${taskId}`)).statusCode).toBe(200);
    expect(await handle.db.select().from(comments).where(eq(comments.id, comment.id))).toEqual([]);
  });
});
