/**
 * P3-A2: an edited video uploaded without a planned one gets a task, exactly
 * one: the video's name, the first status, nobody assigned.
 */
import { randomUUID } from "node:crypto";
import {
  and, asc, auditLogs, deliverables, eq, outboxEvents, projects, tasks, uploadSessions, versions, waitForLockWaits, workflowStatuses,
} from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, cookie, handle, startHarnessWith, stopHarness } from "../test/fixtures.js";

const fake = createFakeStorage();
beforeAll(async () => {
  await startHarnessWith(undefined, fake);
}, 90_000);
afterAll(stopHarness);
beforeEach(async () => {
  await handle.db.update(uploadSessions).set({ status: "aborted" }).where(eq(uploadSessions.status, "open"));
});

const call = (url: string, payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url: `/api/v1/workspace/uploads${url}`, headers: { cookie, "x-workspace-slug": "studio-a", ...headers }, payload });

/** A session whose object is in storage, ready to complete. */
async function uploaded(name: string, over: Record<string, unknown> = {}) {
  const response = await call(
    "",
    { intent: "new_deliverable", projectId: "project-a", newDeliverableName: name, fileName: "cut.mp4", size: 1000, mime: "video/mp4", ...over },
    { "idempotency-key": randomUUID() },
  );
  expect(response.statusCode, response.body).toBe(201);
  const session = response.json() as { id: string; objectKey: string; contentType: string };
  fake.finalize(session.objectKey, { contentLength: 1000, contentType: session.contentType });
  return session;
}
const complete = (s: { id: string }) => call(`/${s.id}/complete`, {});
const completed = async (s: { id: string }) => {
  const response = await complete(s);
  expect(response.statusCode, response.body).toBe(200);
  return (response.json() as { result: { versionId: string; deliverableId: string } }).result;
};
const tasksNamed = (title: string) => handle.db.select().from(tasks).where(and(eq(tasks.workspaceId, "a"), eq(tasks.title, title)));
const videoOf = async (deliverableId: string) => (await handle.db.select().from(deliverables).where(eq(deliverables.id, deliverableId)))[0]!;
const firstStatus = async () =>
  (await handle.db.select().from(workflowStatuses).where(eq(workflowStatuses.workspaceId, "a")).orderBy(asc(workflowStatuses.position)).limit(1))[0]!;

describe("a new edited video", () => {
  it("gets one task in the first status, with its name and nobody assigned", async () => {
    const session = await uploaded("Teaser");
    const result = await completed(session);
    const made = await tasksNamed("Teaser");
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ projectId: "project-a", statusId: (await firstStatus()).id, assigneeId: null, rowVersion: 0 });
    expect((await videoOf(result.deliverableId)).taskId).toBe(made[0]!.id);
    expect(await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, made[0]!.id))).toMatchObject([
      { action: "task.created", targetType: "task", metadata: { projectId: "project-a", uploadSessionId: session.id } },
    ]);
    const events = await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, result.versionId));
    expect(events.find((event) => event.type === "version.upload_completed")!.payload).toMatchObject({ taskId: made[0]!.id });
  });

  it("makes no second one when the completion is sent again", async () => {
    const session = await uploaded("Replayed");
    const first = await completed(session);
    expect(await completed(session)).toEqual(first);
    expect(await tasksNamed("Replayed")).toHaveLength(1);
  });

  /**
   * Both completions of one upload held at the project row. A second one that
   * comes while the claim is fresh is told so; one that takes a stale claim
   * over goes on, and whichever commits first makes the only video and task.
   */
  it.each(["while the first's claim is fresh", "after the first's claim went stale"])("two completions, the second %s", async (when) => {
    const name = `Race ${when}`;
    const session = await uploaded(name);
    const stale = when.endsWith("stale");
    const holder = await handle.pool.connect();
    let answers;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM projects WHERE id = 'project-a' FOR UPDATE");
      const first = Promise.resolve(complete(session));
      await waitForLockWaits(handle.pool, 1);
      if (stale) await handle.db.update(uploadSessions).set({ updatedAt: new Date(Date.now() - 600_000) }).where(eq(uploadSessions.id, session.id));
      const second = Promise.resolve(complete(session));
      if (stale) await waitForLockWaits(handle.pool, 2);
      else await second;
      await holder.query("COMMIT");
      answers = await Promise.all([first, second]);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    expect(answers.map((r) => r.statusCode)).toEqual(stale ? [200, 200] : [200, 409]);
    if (stale) expect(answers[0]!.json()).toEqual(answers[1]!.json());
    expect(await tasksNamed(name)).toHaveLength(1);
    expect(await handle.db.select().from(versions).where(eq(versions.originalKey, session.objectKey))).toHaveLength(1);
  });

  it("makes none for a new version, or an upload to a task", async () => {
    const { deliverableId } = await completed(await uploaded("Versioned"));
    const count = async () => (await handle.db.select().from(tasks).where(eq(tasks.workspaceId, "a"))).length;
    const before = await count();
    await completed(await uploaded("ignored", { intent: "new_version", targetDeliverableId: deliverableId, newDeliverableName: undefined }));
    const [task] = await tasksNamed("Versioned");
    const onTask = await completed(await uploaded("On a task", { taskId: task!.id }));
    expect((await videoOf(onTask.deliverableId)).taskId).toBe(task!.id);
    expect(await count()).toBe(before);
  });
});

describe("a new version of a video whose project was just deleted", () => {
  it("waits for the delete and is told the project is gone", async () => {
    const projectId = `going-${randomUUID()}`;
    await handle.db.insert(projects).values({ id: projectId, workspaceId: "a", name: "Going" });
    const first = await completed(await uploaded("Going cut", { projectId }));
    const next = await uploaded("Going cut", { projectId, intent: "new_version", newDeliverableName: undefined, targetDeliverableId: first.deliverableId });

    // The delete holds the project and is not committed when the completion starts.
    const holder = await handle.pool.connect();
    let answer;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM projects WHERE id = $1 FOR UPDATE", [projectId]);
      await holder.query("UPDATE projects SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1", [projectId]);
      const sent = Promise.resolve(complete(next));
      // It either waits for the delete, or goes through without asking.
      await Promise.race([sent, waitForLockWaits(handle.pool, 1)]);
      await holder.query("COMMIT");
      answer = await sent;
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    expect(answer.statusCode, answer.body).toBe(404);
    expect(answer.json()).toMatchObject({ code: "PROJECT_NOT_FOUND" });
    expect(await handle.db.select().from(versions).where(eq(versions.deliverableId, first.deliverableId))).toHaveLength(1);
  });
});
