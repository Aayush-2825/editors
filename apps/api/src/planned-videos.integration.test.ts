/**
 * Planned videos and section 1 of a project (FOLDERS-V2-AND-HIERARCHY-PLAN §7.5,
 * §10, §11): a deliverable without a version, who is paid for it, the edited
 * list, and every reader that must not know of it before its first version.
 */
import { randomUUID } from "node:crypto";
import {
  and,
  deliverables,
  editorLedgerEntries,
  eq,
  notifications,
  projects,
  tasks,
  versions,
  workflowStatuses,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { makeLink } from "../test/guest-browser.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, handle, inviteUser, stopHarness } from "../test/fixtures.js";
import {
  addVideo,
  as,
  assign,
  giveTask,
  grant,
  makeProject,
  startHierarchyHarnessWith,
  userIds,
  WHO,
  WORK,
  type Who,
} from "../test/hierarchy-harness.js";
import { deliverAll } from "../test/consume.js";
import { queriesOf } from "../test/queries.js";
import { bothOrders, lastAudit, outcome } from "../test/raw-tree.js";

const fake = createFakeStorage();
beforeAll(() => startHierarchyHarnessWith(fake), 60_000);
afterAll(stopHarness);

let projectId: string;
beforeEach(async () => {
  projectId = await makeProject({ clientId: "client-a" });
  await assign("editor", projectId);
  await assign("writer", projectId);
  await giveTask("tasked", projectId);
});

type Planned = { deliverableId: string; taskId: string };
const plan = (body: object = {}, who: Who = "pm", project = projectId, headers?: Record<string, string>) =>
  as(who, "POST", `/projects/${project}/videos/plan`, { name: "Hero cut", ...body }, headers);
async function planned(body: object = {}, who: Who = "pm") {
  const response = await plan(body, who);
  expect(response.statusCode, response.body).toBe(201);
  return response.json() as Planned;
}
const video = async (id: string) => (await handle.db.select().from(deliverables).where(eq(deliverables.id, id)))[0]!;
const taskOf = async (id: string) => (await handle.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const reassign = (taskId: string, who: Who | null) => as("pm", "PATCH", `/tasks/${taskId}`, { assigneeId: who && userIds[who] });

/** An upload whose file has arrived: only `complete` is left. */
async function arrived(who: Who, target: string | null, project = projectId) {
  const response = await as(who, "POST", "/uploads", {
    projectId: project,
    fileName: "cut.mp4",
    size: 1000,
    mime: "video/mp4",
    ...(target ? { intent: "new_version", targetDeliverableId: target } : { intent: "new_deliverable", newDeliverableName: "Straight in" }),
  });
  expect(response.statusCode, response.body).toBe(201);
  const { id, objectKey, contentType } = response.json() as { id: string; objectKey: string; contentType: string };
  fake.finalize(objectKey, { contentLength: 1000, contentType });
  return id;
}
const complete = (who: Who, uploadId: string) => as(who, "POST", `/uploads/${uploadId}/complete`, {});
async function upload(who: Who, target: string | null) {
  const response = await complete(who, await arrived(who, target));
  expect(response.statusCode, response.body).toBe(200);
  return (response.json() as { result: { versionId: string; deliverableId: string; versionNumber: number } }).result;
}
/** Versions of a video that are ready and shared, as the worker and a manager leave them. */
async function release(deliverableId: string) {
  const [newest] = await handle.db
    .update(versions)
    .set({ processingStatus: "ready", isClientVisible: true, posterKey: null })
    .where(eq(versions.deliverableId, deliverableId))
    .returning({ id: versions.id });
  await handle.db.update(deliverables).set({ currentVersionId: newest!.id }).where(eq(deliverables.id, deliverableId));
}

describe("planning a video", () => {
  it("makes a task and a video without a version or a payee, in one transaction, with one audit row", async () => {
    const dueAt = "2027-01-31T10:00:00.000Z";
    const made = await planned({ name: "  Hero cut ", description: "Sixty seconds.", assigneeId: userIds.editor, dueAt, group: "Reels" });
    expect(await video(made.deliverableId)).toMatchObject({
      projectId,
      taskId: made.taskId,
      name: "Hero cut",
      folderName: "Reels",
      createdById: userIds.pm,
      currentVersionId: null,
      payableEditorId: null,
      status: "draft",
    });
    const task = await taskOf(made.taskId);
    expect(task).toMatchObject({ projectId, title: "Hero cut", description: "Sixty seconds.", assigneeId: userIds.editor, createdById: userIds.pm });
    expect(task.dueAt?.toISOString()).toBe(dueAt);
    expect(await handle.db.select().from(versions).where(eq(versions.deliverableId, made.deliverableId))).toEqual([]);
    expect(await lastAudit(made.deliverableId)).toMatchObject({
      action: "deliverable.planned",
      targetType: "deliverable",
      actorUserId: userIds.pm,
      metadata: { projectId, taskId: made.taskId },
    });
    const { rows } = await handle.pool.query<{ xmin: string }>(
      "select xmin::text from deliverables where id = $1 union select xmin::text from tasks where id = $2 union select xmin::text from audit_logs where target_id = $1",
      [made.deliverableId, made.taskId],
    );
    expect(rows).toHaveLength(1);
  });

  it("runs once for one Idempotency-Key, and needs one", async () => {
    const headers = { "idempotency-key": randomUUID() };
    const [first, again] = [await plan({}, "pm", projectId, headers), await plan({}, "pm", projectId, headers)];
    expect(again.json()).toEqual(first.json());
    expect(await handle.db.select().from(deliverables).where(eq(deliverables.projectId, projectId))).toHaveLength(1);
    expect(outcome(await plan({}, "pm", projectId, {}))).toBe("400 IDEMPOTENCY_KEY_REQUIRED");
  });

  it("who may: managers with an assignee, people of the project without one, nobody else", async () => {
    const answers: Record<string, unknown[]> = {};
    for (const who of WHO) answers[who] = [outcome(await plan({}, who)), outcome(await plan({ assigneeId: userIds.editor }, who))];
    expect(answers).toEqual({
      owner: [201, 201],
      pm: [201, 201],
      editor: [201, "403 FORBIDDEN"],
      writer: [201, "403 FORBIDDEN"],
      tasked: ["403 FORBIDDEN", "403 FORBIDDEN"],
      client: ["404 NOT_FOUND", "404 NOT_FOUND"],
    });
    await grant(projectId);
    expect(outcome(await plan({}, "client"))).toBe("403 FORBIDDEN");
  });

  it("refuses a client, a stranger and a missing project; makes nothing", async () => {
    const count = async () => (await handle.db.select().from(tasks).where(eq(tasks.projectId, projectId))).length;
    const before = await count();
    expect(outcome(await plan({ assigneeId: userIds.client }))).toBe("400 INVALID_ASSIGNEE");
    expect(outcome(await plan({ assigneeId: "nobody" }))).toBe("404 ASSIGNEE_NOT_FOUND");
    expect(outcome(await plan({}, "pm", "nothing"))).toBe("404 NOT_FOUND");
    expect(outcome(await plan({ name: " " }))).toBe("400 VALIDATION_ERROR");
    expect(await count()).toBe(before);
  });

  it("tells the assignee once, and never the person who planned it", async () => {
    const told = async (taskId: string) => {
      await deliverAll(handle, "a");
      return (await handle.db.select().from(notifications).where(eq(notifications.type, "task_assigned"))).filter((row) => row.linkUrl?.includes(projectId) && row.title.includes(taskId));
    };
    const name = randomUUID();
    const headers = { "idempotency-key": randomUUID() };
    for (let i = 0; i < 2; i++) expect((await plan({ name, assigneeId: userIds.editor }, "pm", projectId, headers)).statusCode).toBe(201);
    expect((await told(name)).map((row) => row.userId)).toEqual([userIds.editor]);
    const own = randomUUID();
    await planned({ name: own, assigneeId: userIds.pm });
    expect(await told(own)).toEqual([]);
  });

  it("a read-only workspace plans nothing and still lists", async () => {
    await planned();
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      expect(outcome(await plan())).toMatch(/^403/);
      expect((await edited("pm")).items).toHaveLength(1);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
  });
});

describe("who is paid for a planned video", () => {
  const payee = async (id: string) => (await video(id)).payableEditorId;

  it("nobody until the first version is committed, then the task's assignee", async () => {
    const made = await planned({ assigneeId: userIds.editor });
    const session = await arrived("pm", made.deliverableId);
    expect(await payee(made.deliverableId)).toBeNull();
    expect((await complete("pm", session)).statusCode).toBe(200);
    expect(await payee(made.deliverableId)).toBe(userIds.editor);
  });

  it("the assignee at that moment, not the one it was planned for", async () => {
    const made = await planned({ assigneeId: userIds.editor });
    await reassign(made.taskId, "tasked");
    expect(await payee(made.deliverableId)).toBeNull();
    await upload("pm", made.deliverableId);
    expect(await payee(made.deliverableId)).toBe(userIds.tasked);
  });

  it("the uploader when nobody is assigned; nobody when that person, or the assignee, is no editor", async () => {
    const mine = await planned();
    await upload("editor", mine.deliverableId);
    expect(await payee(mine.deliverableId)).toBe(userIds.editor);

    const managers = await planned();
    await upload("pm", managers.deliverableId);
    expect(await payee(managers.deliverableId)).toBeNull();

    // D6 as shipped: an assignee who is no editor does not pass it on to the uploader.
    const writers = await planned({ assigneeId: userIds.writer });
    await upload("editor", writers.deliverableId);
    expect(await payee(writers.deliverableId)).toBeNull();
  });

  it("is never rewritten: not by a reassignment, not by a later version, not when it was left empty", async () => {
    const made = await planned({ assigneeId: userIds.editor });
    await upload("editor", made.deliverableId);
    await reassign(made.taskId, "tasked");
    await upload("tasked", made.deliverableId);
    expect(await payee(made.deliverableId)).toBe(userIds.editor);

    const empty = await planned();
    await upload("pm", empty.deliverableId);
    await reassign(empty.taskId, "tasked");
    const second = await upload("editor", empty.deliverableId);
    expect(second.versionNumber).toBe(2);
    expect(await payee(empty.deliverableId)).toBeNull();
  });

  it("the first version ever, not the first that is left: a deleted v1 still counts", async () => {
    const made = await planned();
    const { versionId } = await upload("pm", made.deliverableId);
    await handle.db.update(versions).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(versions.id, versionId));
    expect(await video(made.deliverableId)).toMatchObject({ currentVersionId: null, payableEditorId: null });
    expect((await upload("editor", made.deliverableId)).versionNumber).toBe(2);
    expect(await payee(made.deliverableId)).toBeNull();
  });

  it("whom a manager chose before the first version is kept", async () => {
    const made = await planned({ assigneeId: userIds.tasked });
    const chosen = await as("pm", "PUT", `/deliverables/${made.deliverableId}/payable-editor`, { userId: userIds.editor, expectedRowVersion: 0 });
    expect(chosen.statusCode, chosen.body).toBe(200);
    await upload("tasked", made.deliverableId);
    expect(await payee(made.deliverableId)).toBe(userIds.editor);
  });

  it("a manager who last saw it unpaid is told that it changed", async () => {
    const made = await planned({ assigneeId: userIds.tasked });
    await upload("tasked", made.deliverableId);
    const late = await as("pm", "PUT", `/deliverables/${made.deliverableId}/payable-editor`, { userId: userIds.editor, expectedRowVersion: 0 });
    expect(late.statusCode, late.body).toBe(409);
    expect(await payee(made.deliverableId)).toBe(userIds.tasked);
  });

  it("a video born of an upload is paid as before", async () => {
    const { deliverableId } = await upload("editor", null);
    expect(await payee(deliverableId)).toBe(userIds.editor);
  });
});

describe("races", () => {
  const task = ({ taskId }: { taskId: string }) => ({ table: "tasks" as const, id: taskId });

  it("first upload × reassign: whoever was assigned when the version was committed", async () => {
    const [uploadFirst, reassignFirst] = await bothOrders(
      async () => {
        const made = await planned({ assigneeId: userIds.editor });
        return { projectId, ...made, session: await arrived("pm", made.deliverableId) };
      },
      ({ session }) => complete("pm", session),
      ({ taskId }) => reassign(taskId, "tasked"),
      task,
    );
    expect([uploadFirst.a, uploadFirst.b, reassignFirst.a, reassignFirst.b]).toEqual([200, 200, 200, 200]);
    expect((await video(uploadFirst.fixture.deliverableId)).payableEditorId).toBe(userIds.editor);
    expect((await video(reassignFirst.fixture.deliverableId)).payableEditorId).toBe(userIds.tasked);
  });

  it("two first uploads: v1 and v2, and v1 decides who is paid", async () => {
    const results = await bothOrders(
      async () => {
        const made = await planned();
        return { projectId, ...made, one: await arrived("editor", made.deliverableId), two: await arrived("pm", made.deliverableId) };
      },
      ({ one }) => complete("editor", one),
      ({ two }) => complete("pm", two),
      ({ deliverableId }) => ({ table: "deliverables", id: deliverableId }),
    );
    const paid = [];
    for (const { fixture, a, b } of results) {
      expect([a, b]).toEqual([200, 200]);
      const rows = await handle.db.select().from(versions).where(eq(versions.deliverableId, fixture.deliverableId));
      expect(rows.map((row) => row.versionNumber).sort()).toEqual([1, 2]);
      paid.push((await video(fixture.deliverableId)).payableEditorId);
    }
    expect(paid).toEqual([userIds.editor, null]);
  });

  it("plan × remove the assignee: planned for them in time, or 404", async () => {
    const [first, second] = await bothOrders(
      async () => {
        const id = randomUUID();
        const { userId } = await inviteUser({ email: `${id}@starship.test`, name: "Leaver" });
        await handle.db.insert(workspaceMembers).values({ id, workspaceId: "a", userId, role: "editor" });
        return { projectId, memberId: id, userId };
      },
      ({ userId }) => plan({ assigneeId: userId }),
      ({ memberId }) => as("owner", "DELETE", `/members/${memberId}`),
      ({ memberId }) => ({ table: "workspace_members", id: memberId }),
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([201, 200, "404 ASSIGNEE_NOT_FOUND", 200]);
    expect(await handle.db.select().from(tasks).where(eq(tasks.assigneeId, second.fixture.userId))).toEqual([]);
  });

  it("plan × delete the project: gone with it, or 404", async () => {
    const [first, second] = await bothOrders(
      async () => ({ projectId: await makeProject({ clientId: null }) }),
      (fixture) => plan({}, "pm", fixture.projectId),
      (fixture) => as("owner", "DELETE", `/projects/${fixture.projectId}`),
      (fixture) => ({ table: "projects", id: fixture.projectId }),
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([201, 200, "404 PROJECT_NOT_FOUND", 200]);
    // The delete marks the project: a plan made first stays under it, one made after never is.
    for (const [{ fixture }, made] of [[first, 1], [second, 0]] as const) {
      expect(await handle.db.select().from(tasks).where(eq(tasks.projectId, fixture.projectId))).toHaveLength(made);
    }
  });
});

interface Item {
  deliverableId: string;
  name: string;
  description: string | null;
  group: string | null;
  posterUrl: string | null;
  durationMs: number | null;
  versionId: string | null;
  versionNumber: number | null;
  status: { source: "task" | "review"; key: string; label: string };
  editor: { name: string } | null;
  client: { name: string } | null;
  dueAt: string | null;
  taskId: string | null;
  _perm: { actions: string[] };
}
type Page = { items: Item[]; nextCursor: string | null };
async function edited(who: Who, query = "", project = projectId) {
  const response = await as(who, "GET", `/projects/${project}/edited?${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as Page;
}
const names = (page: Page) => page.items.map((item) => item.name);

describe("the edited list", () => {
  it("one planned video, field by field, and nothing else", async () => {
    const made = await planned({ description: "d".repeat(500), assigneeId: userIds.editor, dueAt: "2027-01-31T10:00:00.000Z", group: "Reels" });
    const [status] = await handle.db
      .select({ label: workflowStatuses.label, key: workflowStatuses.systemCategory })
      .from(workflowStatuses)
      .innerJoin(tasks, eq(tasks.statusId, workflowStatuses.id))
      .where(eq(tasks.id, made.taskId));
    const { items, nextCursor } = await edited("pm");
    expect(nextCursor).toBeNull();
    expect(items).toHaveLength(1);
    const { _perm, ...item } = items[0]!;
    expect(item).toEqual({
      deliverableId: made.deliverableId,
      name: "Hero cut",
      description: "d".repeat(200),
      group: "Reels",
      posterUrl: null,
      durationMs: null,
      versionId: null,
      versionNumber: null,
      status: { source: "task", ...status },
      editor: { name: "Person editor" },
      client: { name: expect.any(String) },
      dueAt: "2027-01-31T10:00:00.000Z",
      taskId: made.taskId,
    });
    expect(_perm.actions).toContain("upload");
  });

  it("a video with a version shows the current one, with its picture and length", async () => {
    const id = await addVideo(projectId, "internal");
    await handle.db
      .update(versions)
      .set({ posterKey: `workspaces/a/derived/v-${id}/p1/poster.jpg`, durationFrames: 250, fpsNum: 25, fpsDen: 1 })
      .where(eq(versions.id, `v-${id}`));
    await handle.db.update(deliverables).set({ currentVersionId: `v-${id}` }).where(eq(deliverables.id, id));
    // A newer one that is still being processed does not stand in for it.
    await handle.db.insert(versions).values({ id: `w-${id}`, workspaceId: "a", deliverableId: id, versionNumber: 2, originalKey: "k", uploadedBy: userIds.pm });
    const { items } = await edited("pm");
    expect(items[0]).toMatchObject({ versionId: `v-${id}`, versionNumber: 1, durationMs: 10_000, description: null, editor: null, taskId: null, dueAt: null });
    expect(items[0]!.posterUrl).toContain("poster.jpg");
    // Before any version is ready there is still one to open.
    await handle.db.update(deliverables).set({ currentVersionId: null }).where(eq(deliverables.id, id));
    expect((await edited("pm")).items[0]).toMatchObject({ versionId: `w-${id}`, versionNumber: 2 });
  });

  it("never signs a picture that is not this workspace's", async () => {
    const id = await addVideo(projectId, "internal");
    await handle.db.update(versions).set({ posterKey: "workspaces/b/derived/v/p1/poster.jpg" }).where(eq(versions.id, `v-${id}`));
    await handle.db.update(deliverables).set({ currentVersionId: `v-${id}` }).where(eq(deliverables.id, id));
    expect((await edited("pm")).items[0]).toMatchObject({ versionNumber: 1, posterUrl: null });
  });

  it("status: the task's own label with a task, else the review status in the same words", async () => {
    const bare: Record<string, { status?: (typeof deliverables.$inferInsert)["status"]; deliveredAt?: Date }> = {
      "Backlog": {},
      "In Progress": { status: "draft" },
      "In Review": { status: "in_review" },
      "Ready to send": { status: "internal_approved" },
      "Changes Requested": { status: "changes_requested" },
      "Approved": { status: "approved" },
      "Delivered": { status: "approved", deliveredAt: new Date() },
    };
    for (const [name, set] of Object.entries(bare)) {
      const id = await addVideo(projectId, name === "Backlog" ? "planned" : "internal");
      await handle.db.update(deliverables).set({ name, ...set }).where(eq(deliverables.id, id));
    }
    const [own] = await handle.db
      .insert(workflowStatuses)
      .values({ id: randomUUID(), workspaceId: "a", label: "Colour pass", systemCategory: "in_progress", color: "#000000", position: 90, isDefault: false })
      .returning();
    const made = await planned({ name: "With a task" });
    await handle.db.update(tasks).set({ statusId: own!.id }).where(eq(tasks.id, made.taskId));

    const { items } = await edited("pm");
    expect(Object.fromEntries(items.map((item) => [item.name, item.status]))).toEqual({
      "Backlog": { source: "review", key: "backlog", label: "Backlog" },
      "In Progress": { source: "review", key: "in_progress", label: "In Progress" },
      "In Review": { source: "review", key: "in_review", label: "In Review" },
      "Ready to send": { source: "review", key: "ready_to_send", label: "Ready to send" },
      "Changes Requested": { source: "review", key: "changes_requested", label: "Changes Requested" },
      "Approved": { source: "review", key: "approved", label: "Approved" },
      "Delivered": { source: "review", key: "delivered", label: "Delivered" },
      "With a task": { source: "task", key: "in_progress", label: "Colour pass" },
    });
    // The filter gives exactly the rows that show that status.
    for (const key of ["backlog", "in_progress", "in_review", "ready_to_send", "changes_requested", "approved", "delivered", "archived"]) {
      expect(names(await edited("pm", `status=${key}`)).sort(), key).toEqual(
        items.filter((item) => item.status.key === key).map((item) => item.name).sort(),
      );
    }
    expect((await as("pm", "GET", `/projects/${projectId}/edited?status=nonsense`)).statusCode).toBe(400);
  });

  it("filters by editor and group", async () => {
    await planned({ name: "Hers", assigneeId: userIds.editor, group: "Reels" });
    await planned({ name: "Theirs", assigneeId: userIds.tasked, group: "Ads" });
    await planned({ name: "Open" });
    const of = async (query: string, who: Who = "pm") => names(await edited(who, query)).sort();
    expect(await of(`assigneeId=${userIds.editor}`)).toEqual(["Hers"]);
    expect(await of("assigneeId=me", "editor")).toEqual(["Hers"]);
    expect(await of("assigneeId=none")).toEqual(["Open"]);
    expect(await of("group=Ads")).toEqual(["Theirs"]);
    expect(await of(`group=Ads&assigneeId=${userIds.editor}`)).toEqual([]);
  });

  it("shows each role exactly the live videos it may see, planned ones among them", async () => {
    const own = await makeProject({ clientId: "client-a" });
    await assign("editor", own);
    await assign("writer", own);
    await giveTask("tasked", own);
    await grant(own);
    const [mine] = await handle.db.select().from(tasks).where(eq(tasks.projectId, own));
    const ids: Record<string, string> = {};
    for (const work of WORK) ids[work] = await addVideo(own, work);
    ids.archived = await addVideo(own, "internal", true);
    ids.theirs = await addVideo(own, "planned");
    await handle.db.update(deliverables).set({ taskId: mine!.id }).where(eq(deliverables.id, ids.theirs));
    const nameOf = Object.fromEntries(Object.entries(ids).map(([name, id]) => [id, name]));
    const seen = async (who: Who) => (await edited(who, "", own)).items.map((item) => nameOf[item.deliverableId]).sort();
    const all = ["deletedVersion", "internal", "planned", "shared", "theirs", "trashed"];
    for (const who of ["owner", "pm", "editor", "writer"] as const) expect(await seen(who), who).toEqual(all);
    expect(await seen("tasked")).toEqual(["theirs"]);
  });

  it("a client and a stranger learn nothing, not even that the project exists", async () => {
    await planned();
    const ask = async (project: string) => {
      const { statusCode, body } = await as("client", "GET", `/projects/${project}/edited`);
      return { statusCode, body: body.replace(/"requestId":"[^"]*"/, "") };
    };
    const hidden = await ask(projectId);
    expect(hidden.statusCode).toBeGreaterThanOrEqual(403);
    await grant(projectId);
    expect(await ask(projectId)).toEqual(hidden);
    expect(await ask("nothing")).toEqual(hidden);

    const elsewhere = await makeProject({ clientId: null });
    const unknown = await as("editor", "GET", "/projects/nothing/edited");
    expect((await as("editor", "GET", `/projects/${elsewhere}/edited`)).statusCode).toBe(404);
    expect(unknown.statusCode).toBe(404);
  });

  it.each(["updated_desc", "name_asc"])("pages by %s have no gap and no repeat, and a cursor is good for its own list only", async (sort) => {
    const at = new Date("2026-05-01T10:00:00Z");
    const ids = [];
    for (let n = 0; n < 7; n++) ids.push((await planned({ name: n % 2 ? "Same" : "same" })).deliverableId);
    await handle.db.update(deliverables).set({ updatedAt: at }).where(eq(deliverables.projectId, projectId));
    const seen: string[] = [];
    let cursor: string | null = null;
    let first: string | null = null;
    do {
      const page: Page = await edited("pm", `sort=${sort}&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      seen.push(...page.items.map((item) => item.deliverableId));
      cursor = page.nextCursor;
      first ??= cursor;
    } while (cursor);
    expect(seen).toHaveLength(7);
    expect([...seen].sort()).toEqual([...ids].sort());
    const other = await as("pm", "GET", `/projects/${projectId}/edited?sort=${sort}&limit=3&status=backlog&cursor=${encodeURIComponent(first!)}`);
    expect(outcome(other)).toBe("400 INVALID_CURSOR");
  });

  it("costs the same for 1 row and for 50", async () => {
    const own = await makeProject({ clientId: "client-a" });
    await assign("editor", own);
    const fill = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const id = await addVideo(own, i % 2 ? "internal" : "planned");
        await giveTask("tasked", own);
        const [task] = await handle.db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.projectId, own), eq(tasks.title, "Cut"))).limit(1);
        await handle.db.update(deliverables).set({ taskId: task!.id }).where(eq(deliverables.id, id));
        await handle.db.update(tasks).set({ title: `Task ${id}` }).where(eq(tasks.id, task!.id));
      }
    };
    const cost = async () => {
      const result: Record<string, number> = {};
      for (const who of ["pm", "editor", "tasked"] as const) result[who] = await queriesOf(() => edited(who, "limit=50", own));
      return result;
    };
    await fill(1);
    const one = await cost();
    await fill(49);
    expect((await edited("tasked", "limit=50", own)).items).toHaveLength(50);
    expect(await cost()).toEqual(one);
    for (const n of Object.values(one)) expect(n).toBeGreaterThan(3);
  }, 30_000);
});

/** Every reader of `deliverables` that is not section 1 (the sweep in the PR). */
describe("nowhere else before its first version", () => {
  const MARK = "zebra-plan";
  let made: Planned;
  let shareUrl: string;
  const guest = async () => {
    const response = await app.inject({ method: "GET", url: shareUrl });
    expect(response.statusCode, response.body).toBe(200);
    return response.body;
  };
  const read = async (who: Who, url: string) => {
    const response = await as(who, "GET", url);
    expect(response.statusCode, `${url}: ${response.body}`).toBe(200);
    return response;
  };
  beforeEach(async () => {
    await grant(projectId);
    await addVideo(projectId, "shared");
    const link = await as("pm", "POST", "/share-links", { scope: "folder", mode: "review", projectId, canComment: true });
    expect(link.statusCode, link.body).toBe(201);
    shareUrl = `/api/v1/share/${(link.json() as { token: string }).token}`;
  });
  afterEach(async () => {
    await handle.db.delete(projects).where(eq(projects.id, projectId));
  });

  const plant = async () => void (made = await planned({ name: MARK, assigneeId: userIds.editor, group: `${MARK}-group` }));
  const VIEWS = ["needs_review", "revisions", "ready_for_client", "approved", "delivered"];

  /** What each reader says, with and without the planned video: it must be the same. */
  const readers: Record<string, () => Promise<unknown>> = {
    "client: project videos and counts": async () => (await read("client", `/projects/${projectId}/videos`)).json(),
    "client: portal": async () => (await read("client", "/portal")).json(),
    "client: portal tree and counts": async () => (await read("client", "/portal/hierarchy")).json(),
    "client: search": async () => (await read("client", `/search?q=${MARK}`)).json(),
    "guest: share view": async () => JSON.parse(await guest()),
    "staff: project videos and folder counts": async () => (await read("pm", `/projects/${projectId}/videos`)).json(),
    "staff: videos of the group": async () => (await read("pm", `/projects/${projectId}/videos?folderName=${MARK}-group`)).json(),
    "staff: download of the project": async () => (await read("pm", `/projects/${projectId}/folders/download`)).json(),
    "staff: search, videos": async () => ((await read("pm", `/search?q=${MARK}`)).json() as { videos: unknown[] }).videos,
    "staff: review queue": async () =>
      Promise.all(
        VIEWS.map(async (view) => {
          const { items, counts } = (await read("pm", `/review-queue?view=${view}`)).json() as { items: unknown[]; counts: unknown };
          return { items, counts };
        }),
      ),
    "owner: storage": async () => (await read("owner", "/billing")).json(),
    // Its task is a task like any other and does count there.
    "owner: workload, uploads and storage": async () => {
      const { uploadCadence, storage, clipsNeedingRevision } = (await read("owner", "/workload")).json() as Record<string, unknown>;
      expect(uploadCadence).toBeDefined();
      expect(storage).toBeDefined();
      return { uploadCadence, storage, clipsNeedingRevision };
    },
    "owner: ledger": async () => handle.db.select().from(editorLedgerEntries).where(eq(editorLedgerEntries.workspaceId, "a")),
  };
  /** Signed links and times of access differ between two reads of one state. */
  const settle = (value: unknown) => JSON.stringify(value, (key, child) => (/url$/i.test(key) ? null : child));

  it.each(Object.keys(readers))("%s", async (name) => {
    const before = settle(await readers[name]!());
    await plant();
    const after = settle(await readers[name]!());
    expect(after).not.toContain(MARK);
    expect(after).not.toContain(made.deliverableId);
    expect(after).toBe(before);
  });

  it("a client who knows its id can do nothing with it", async () => {
    await plant();
    const hidden = async (id: string) =>
      Promise.all([
        as("client", "POST", "/uploads", { intent: "new_version", projectId, targetDeliverableId: id, fileName: "c.mp4", size: 1, mime: "video/mp4" }),
        as("client", "POST", "/share-links", { scope: "video", mode: "review", assetId: id }),
        as("client", "PATCH", `/videos/assets/${id}`, { title: "Mine" }),
        as("client", "POST", `/videos/assets/${id}/archive`, { expectedRowVersion: 0 }),
        as("client", "PUT", `/deliverables/${id}/payable-editor`, { userId: null, expectedRowVersion: 0 }),
      ]).then((all) => all.map((r) => [r.statusCode, r.body.replace(/"requestId":"[^"]*"/, "")]));
    expect((await hidden(made.deliverableId)).map(([status]) => status)).toEqual([403, 404, 404, 404, 404]);
    // The same as for a cut that was never shared.
    expect(await hidden(made.deliverableId)).toEqual(await hidden(await addVideo(projectId, "internal")));
  });

  it("a link to the planned video itself cannot be made, and one from before shows a guest an empty page", async () => {
    await plant();
    const refused = await as("pm", "POST", "/share-links", { scope: "video", mode: "review", assetId: made.deliverableId });
    expect([refused.statusCode, (refused.json() as { code: string }).code]).toEqual([422, "EMPTY_SCOPE"]);
    shareUrl = `/api/v1/share/${(await makeLink({ deliverableId: made.deliverableId })).token}`;
    const body = await guest();
    expect(JSON.parse(body)).toMatchObject({ deliverables: [], versions: [] });
    expect(body).not.toContain(MARK);
    expect(body).not.toContain(made.deliverableId);
  });

  it("and everywhere once it has one", async () => {
    const tree = "client: portal tree and counts";
    const before = settle(await readers[tree]!());
    await plant();
    await upload("editor", made.deliverableId);
    await release(made.deliverableId);
    // The tree counts videos and does not name them.
    expect(settle(await readers[tree]!())).not.toBe(before);
    for (const name of Object.keys(readers).slice(0, 9)) if (name !== tree) expect(settle(await readers[name]!()), name).toContain(MARK);
  });

  it("a new upload of the same name is offered the planned video, as version 1", async () => {
    await plant();
    const ask = async (who: Who) =>
      (
        (await as(who, "POST", "/uploads", { intent: "new_deliverable", projectId, newDeliverableName: MARK, fileName: `${MARK}.mp4`, size: 1, mime: "video/mp4" })).json() as {
          duplicateSuggestion: unknown;
        }
      ).duplicateSuggestion;
    expect(await ask("editor")).toEqual({ deliverableId: made.deliverableId, name: MARK, nextVersionNumber: 1, match: "name", matchedVersionNumber: null });
  });

  it("a task is not approved while a video planned under it has no cut", async () => {
    const done = await addVideo(projectId, "internal");
    await plant();
    await handle.db.update(deliverables).set({ taskId: made.taskId, status: "approved", currentVersionId: `v-${done}` }).where(eq(deliverables.id, done));
    await handle.db.update(versions).set({ reviewStatus: "approved" }).where(eq(versions.id, `v-${done}`));
    const [started, approved] = ["in_progress", "approved"].map((systemCategory) => ({ id: randomUUID(), systemCategory }) as const);
    await handle.db
      .insert(workflowStatuses)
      .values([started!, approved!].map((row, n) => ({ ...row, systemCategory: n ? "approved" as const : "in_progress" as const, workspaceId: "a", label: row.id, color: "#000000", position: 50 + n })));
    await handle.db.update(tasks).set({ statusId: started!.id }).where(eq(tasks.id, made.taskId));
    const set = async (id: string, step: "archive" | "unarchive") => {
      const response = await as("pm", "POST", `/videos/assets/${id}/${step}`, { expectedRowVersion: (await video(id)).rowVersion });
      expect(response.statusCode, response.body).toBe(200);
    };
    // Archiving and restoring the approved one asks for the task's status again.
    await set(done, "archive");
    await set(done, "unarchive");
    expect((await taskOf(made.taskId)).statusId).toBe(started!.id);
    // Without the planned one, what is left is approved.
    await set(made.deliverableId, "archive");
    const [now] = await handle.db.select({ category: workflowStatuses.systemCategory }).from(tasks).innerJoin(workflowStatuses, eq(workflowStatuses.id, tasks.statusId)).where(eq(tasks.id, made.taskId));
    expect(now!.category).toBe("approved");
  });
});

describe("GET /scripts?projectId=", () => {
  it("gives the visible scripts of one project, and everything as before without it", async () => {
    const other = await makeProject({ clientId: null });
    const write = async (project: string | null, title: string, who: Who = "pm", visibility = "workspace") => {
      const response = await as(who, "POST", "/scripts", { title, visibility, ...(project ? { projectId: project } : {}) });
      expect(response.statusCode, response.body).toBe(201);
    };
    await write(projectId, "Here");
    await write(projectId, "Private here", "pm", "restricted");
    await write(other, "There");
    await write(null, "Loose");
    const titles = async (who: Who, query = "") => {
      const response = await as(who, "GET", `/scripts${query}`);
      expect(response.statusCode, response.body).toBe(200);
      return (response.json() as { scripts: { title: string }[] }).scripts.map((script) => script.title);
    };
    const all = await titles("editor");
    expect(all).toEqual(expect.arrayContaining(["Here", "There", "Loose"]));
    expect(await titles("editor", `?projectId=${projectId}`)).toEqual(all.filter((title) => title === "Here"));
    expect((await titles("pm", `?projectId=${projectId}`)).sort()).toEqual(["Here", "Private here"]);
    expect(await titles("pm", "?projectId=nothing")).toEqual([]);
  });
});

