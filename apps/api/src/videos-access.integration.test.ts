/**
 * A5.3b PR 2: who may upload, list, archive and delete videos, and who may name
 * a task assignee. One denial per route, and list cost that does not grow.
 */
import { isNull, and,
  auditLogs,
  clientProjectAccess,
  deliverables,
  editorLedgerEntries,
  eq,
  generateId,
  projects,
  reviewRequests,
  tasks,
  uploadSessions,
  users,
  versions,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import { createFakeStorage } from "@repo/storage/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeTestDatabase, app, handle, inviteUser, PASSWORD, startHarnessWith, stopHarness } from "../test/fixtures.js";

type Who = "owner" | "pm" | "editor" | "outsider" | "tasked" | "writer" | "client";

/** `editor` and `writer` are assigned to project-a; `tasked` only holds a task in it. */
const PEOPLE = {
  pm: "project_manager",
  editor: "editor",
  outsider: "editor",
  tasked: "editor",
  writer: "scriptwriter",
  client: "client_reviewer",
} as const;

const fakeStorage = createFakeStorage();
const storage = fakeStorage as StorageClient;

const cookies = {} as Record<Who, string>;
const userIds = {} as Record<Who, string>;
const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };

async function signIn(email: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: HEADERS,
    payload: { email, password: PASSWORD },
  });
  return [response.headers["set-cookie"] ?? []]
    .flat()
    .map((entry) => entry.split(";")[0])
    .join("; ");
}

beforeAll(async () => {
  await startHarnessWith(undefined, storage);
  const { db } = handle;
  for (const who of Object.keys(PEOPLE) as (keyof typeof PEOPLE)[]) {
    const email = `${who}@starship.test`;
    const user = { id: (await inviteUser({ email, name: who, headers: HEADERS })).userId };
    userIds[who] = user!.id;
    await db.insert(workspaceMembers).values({
      id: `m-${who}`,
      workspaceId: "a",
      userId: user!.id,
      role: PEOPLE[who],
      clientId: who === "client" ? "client-a" : null,
    });
    cookies[who] = await signIn(email);
  }
  cookies.owner = await signIn("maya@starship.test");
  const [owner] = await db.select().from(users).where(eq(users.email, "maya@starship.test"));
  userIds.owner = owner!.id;

  await db.insert(projects).values({ id: "project-other", workspaceId: "a", name: "Elsewhere" });
  await db.update(projects).set({ clientId: "client-a" }).where(eq(projects.id, "project-a"));
  await db.insert(clientProjectAccess).values({
    id: generateId(),
    workspaceId: "a",
    clientId: "client-a",
    memberId: "m-client",
    projectId: "project-a",
  });
  for (const who of ["editor", "writer"]) {
    const response = await as("pm", "PUT", "/projects/project-a/member-assignments", {
      memberId: `m-${who}`,
      assigned: true,
    });
    expect(response.statusCode).toBe(200);
  }
  const [status] = await db.select({ statusId: tasks.statusId }).from(tasks).where(eq(tasks.id, "task-a"));
  await db.insert(tasks).values([
    {
      id: "task-mine",
      workspaceId: "a",
      projectId: "project-a",
      statusId: status!.statusId,
      assigneeId: userIds.tasked,
      title: "Mine",
    },
    { id: "task-other", workspaceId: "a", projectId: "project-other", statusId: status!.statusId, title: "Other" },
  ]);
  await db.insert(deliverables).values({
    id: "asset-mine",
    workspaceId: "a",
    projectId: "project-a",
    taskId: "task-mine",
    name: "Tasked cut",
    createdById: owner!.id,
  });
  await db.insert(versions).values({ id: "version-mine", workspaceId: "a", deliverableId: "asset-mine", versionNumber: 1, originalKey: "k", uploadedBy: owner!.id });
  await analyzeTestDatabase();
}, 60_000);
afterAll(stopHarness);
beforeEach(async () => {
  // Sessions left open by earlier tests count toward the per-user cap.
  await handle.db.update(uploadSessions).set({ status: "aborted" }).where(eq(uploadSessions.status, "open"));
  await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
});

const as = (
  who: Who,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  payload?: object,
  extraHeaders: Record<string, string> = {},
) =>
  app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { ...HEADERS, ...extraHeaders, cookie: cookies[who] },
    ...(payload ? { payload } : {}),
  });

/** Initiates an upload; `assetId` makes it a new version, else a new deliverable. */
const upload = (who: Who, body: Record<string, unknown> = {}) => {
  const { assetId, ...rest } = body;
  return as(
    who,
    "POST",
    "/uploads",
    {
      intent: assetId ? "new_version" : "new_deliverable",
      projectId: "project-a",
      ...(assetId ? { targetDeliverableId: assetId } : { newDeliverableName: "Cut" }),
      fileName: "cut.mp4",
      size: 10,
      mime: "video/mp4",
      ...rest,
    },
    { "idempotency-key": randomUUID() },
  );
};

/** Initiates, finalizes the object in storage and completes. */
async function finish(who: Who, body: Record<string, unknown> = {}) {
  const started = await upload(who, body);
  expect(started.statusCode, started.body).toBe(201);
  const session = started.json() as { id: string; objectKey: string };
  fakeStorage.finalize(session.objectKey, { contentLength: Number(body.size ?? 10), contentType: "video/mp4" });
  const done = await as(who, "POST", `/uploads/${session.id}/complete`, {});
  expect(done.statusCode, done.body).toBe(200);
  return (done.json() as { result: { versionId: string; deliverableId: string; versionNumber: number } }).result;
}

/** A fresh deliverable with its versions, newest last and current. */
async function make(
  options: { versions?: number; uploader?: Who; creator?: Who; set?: Partial<typeof deliverables.$inferInsert> } = {},
) {
  const id = generateId();
  await handle.db.insert(deliverables).values({
    id,
    workspaceId: "a",
    projectId: "project-a",
    name: "Made",
    createdById: userIds[options.creator ?? "pm"],
    ...options.set,
  });
  const ids: string[] = [];
  for (let n = 1; n <= (options.versions ?? 1); n++) {
    const versionId = generateId();
    ids.push(versionId);
    await handle.db.insert(versions).values({
      id: versionId,
      workspaceId: "a",
      deliverableId: id,
      versionNumber: n,
      originalKey: "workspaces/a/uploads/made/original",
      uploadedBy: userIds[options.uploader ?? "pm"],
    });
  }
  await handle.db.update(deliverables).set({ currentVersionId: ids.at(-1)! }).where(eq(deliverables.id, id));
  return { id, versions: ids };
}

const exists = async (assetId: string) =>
  (await handle.db.select().from(deliverables).where(and(eq(deliverables.id, assetId), isNull(deliverables.deletedAt)))).length === 1;

describe("upload scope", () => {
  it("needs the project or the task", async () => {
    expect((await upload("editor")).statusCode).toBe(201);
    expect((await upload("writer")).statusCode).toBe(201);
    expect((await upload("outsider")).statusCode).toBe(404);
    expect((await upload("outsider", { assetId: "asset-a" })).statusCode).toBe(404);
    expect((await upload("client")).statusCode).toBe(403);
    // A task alone covers that task's deliverables, not the rest of the project.
    expect((await upload("tasked", { assetId: "asset-mine" })).statusCode).toBe(201);
    expect((await upload("tasked")).statusCode).toBe(403);
    expect((await upload("tasked", { assetId: "asset-a" })).statusCode).toBe(404);
  });

  it("refuses a deliverable or task from another project", async () => {
    const version = await upload("owner", { projectId: "project-other", assetId: "asset-a" });
    expect(version.statusCode).toBe(404);
    expect(version.json()).toMatchObject({ code: "ASSET_NOT_FOUND" });
    const task = await upload("owner", { taskId: "task-other" });
    expect(task.statusCode).toBe(404);
    expect(task.json()).toMatchObject({ code: "TASK_NOT_FOUND" });
  });

  it("takes isClientVisible from owners and PMs only", async () => {
    for (const who of ["pm", "owner"] as const) {
      const { versionId } = await finish(who, { isClientVisible: true });
      const [row] = await handle.db.select().from(versions).where(eq(versions.id, versionId));
      expect([who, row!.isClientVisible]).toEqual([who, true]);
    }
    const sessions = async () => (await handle.db.select().from(uploadSessions)).length;
    const before = await sessions();
    for (const who of ["editor", "writer"] as const) {
      for (const target of [{}, { assetId: "asset-a" }]) {
        const refused = await upload(who, { isClientVisible: true, ...target });
        expect([who, refused.statusCode, refused.json().reason]).toEqual([who, 403, "role"]);
      }
    }
    expect(await sessions()).toBe(before);
  });
});

describe("upload session routes: who is refused", () => {
  it("answers a client reviewer 403 on all five /uploads/:id routes and changes nothing", async () => {
    const started = await upload("editor", { assetId: "asset-a" });
    expect(started.statusCode, started.body).toBe(201);
    const { id, objectKey } = started.json() as { id: string; objectKey: string };
    const calls = [
      ["POST", `/uploads/${id}/sign`, { method: "POST", key: objectKey }],
      ["POST", `/uploads/${id}/started`, { uploadId: "mpu" }],
      ["GET", `/uploads/${id}`, undefined],
      ["POST", `/uploads/${id}/complete`, {}],
      ["POST", `/uploads/${id}/abort`, undefined],
    ] as const;
    for (const [method, url, body] of calls) {
      expect([method, url, (await as("client", method, url, body)).statusCode]).toEqual([method, url, 403]);
    }
    const [row] = await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, id));
    expect(row!.status).toBe("open");
  });

  it("answers someone outside the project 404 and a teammate who did not start it 403", async () => {
    const { id, objectKey } = (await upload("editor", { assetId: "asset-a" })).json() as { id: string; objectKey: string };
    const calls = [
      ["POST", `/uploads/${id}/sign`, { method: "POST", key: objectKey }],
      ["GET", `/uploads/${id}`, undefined],
      ["POST", `/uploads/${id}/complete`, {}],
      ["POST", `/uploads/${id}/abort`, undefined],
    ] as const;
    for (const [method, url, body] of calls) {
      expect([url, (await as("outsider", method, url, body)).statusCode]).toEqual([url, 404]);
      expect([url, (await as("writer", method, url, body)).statusCode]).toEqual([url, 403]);
    }
  });
});

describe("archive", () => {
  const archive = (who: Who, id: string, expectedRowVersion: number) =>
    as(who, "POST", `/videos/assets/${id}/archive`, { expectedRowVersion });

  it("is for owners and PMs, takes the row version, and is audited", async () => {
    const asset = await make();
    const [before] = await handle.db.select().from(deliverables).where(eq(deliverables.id, asset.id));
    expect((await archive("editor", asset.id, before!.rowVersion)).statusCode).toBe(403);
    expect((await archive("client", asset.id, before!.rowVersion)).statusCode).toBe(404);
    expect((await archive("outsider", asset.id, before!.rowVersion)).statusCode).toBe(404);

    const stale = await archive("pm", asset.id, before!.rowVersion + 5);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "STALE_RESOURCE" });

    const done = await archive("pm", asset.id, before!.rowVersion);
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ asset: { isArchived: true, rowVersion: before!.rowVersion + 1 } });
    const audit = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, asset.id));
    expect(audit.map((row) => [row.action, row.actorUserId])).toEqual([["video.asset_archived", userIds.pm]]);

    const repeat = await archive("pm", asset.id, before!.rowVersion + 1);
    expect([repeat.statusCode, repeat.json().code]).toEqual([409, "INVALID_TRANSITION"]);
    expect((await upload("editor", { assetId: asset.id })).statusCode).toBe(403);
  });
});

describe("delete refusals", () => {
  /** Both the deliverable and its current version are kept. */
  async function expectKept(
    asset: { id: string; versions: string[] },
    refusal: { status: number; body: object } = { status: 403, body: { reason: "state" } },
  ) {
    for (const url of [`/videos/assets/${asset.id}`, `/videos/versions/${asset.versions.at(-1)!}`]) {
      const response = await as("owner", "DELETE", url);
      expect([url, response.statusCode]).toEqual([url, refusal.status]);
      expect(response.json()).toMatchObject(refusal.body);
    }
    expect(await exists(asset.id)).toBe(true);
    const rows = await handle.db.select().from(versions).where(eq(versions.deliverableId, asset.id));
    expect(rows).toHaveLength(asset.versions.length);
  }

  it("once approved", async () => {
    await expectKept(await make({ versions: 2, set: { status: "approved" } }));
  });

  it("once delivered", async () => {
    await expectKept(await make({ versions: 2, set: { deliveredAt: new Date() } }));
  });

  it("with a review request", async () => {
    const asset = await make({ versions: 2 });
    await handle.db.insert(reviewRequests).values({
      id: generateId(),
      workspaceId: "a",
      projectId: "project-a",
      deliverableId: asset.id,
      versionId: asset.versions[1]!,
      stage: "internal",
      statusBefore: "draft",
      requestedBy: userIds.pm,
    });
    await expectKept(asset);
    // The other version has no history of its own.
    expect((await as("pm", "DELETE", `/videos/versions/${asset.versions[0]}`)).statusCode).toBe(200);
  });

  it("with a ledger row", async () => {
    const asset = await make();
    await handle.db.insert(editorLedgerEntries).values({
      id: generateId(),
      workspaceId: "a",
      editorUserId: userIds.editor,
      projectId: "project-a",
      deliverableId: asset.id,
      entryType: "adjustment",
      amountCents: 1,
      note: "kept",
    });
    // A8: ledger rows are permanent, and the refusal says so.
    await expectKept(asset, { status: 409, body: { code: "LEDGER_ENTRIES_EXIST" } });
  });

  it("per route: only owners, PMs and whoever made it", async () => {
    const asset = await make({ versions: 2 });
    for (const [who, status] of [["editor", 403], ["client", 404], ["outsider", 404], ["tasked", 404]] as const) {
      const urls = [`/videos/assets/${asset.id}`, `/videos/versions/${asset.versions[1]}`];
      for (const url of urls) expect([who, url, (await as(who, "DELETE", url)).statusCode]).toEqual([who, url, status]);
      const edit = await as(who, "PATCH", `/videos/assets/${asset.id}`, { title: "Taken" });
      // Assigned editors may rename; nobody else here may.
      expect([who, edit.statusCode]).toEqual([who, who === "editor" ? 200 : who === "client" ? 404 : 404]);
    }
    expect(await exists(asset.id)).toBe(true);
  });

  it("an uploader cannot take someone else's deliverable with their only version", async () => {
    const asset = await make({ uploader: "editor", creator: "pm" });
    expect((await as("editor", "DELETE", `/videos/versions/${asset.versions[0]}`)).statusCode).toBe(403);
    expect(await exists(asset.id)).toBe(true);
    expect((await as("pm", "DELETE", `/videos/versions/${asset.versions[0]}`)).statusCode).toBe(200);
    expect(await exists(asset.id)).toBe(false);
  });
});

describe("lists", () => {
  it("shows a task-scoped editor only their task's videos", async () => {
    const response = await as("tasked", "GET", "/projects/project-a/videos");
    expect(response.statusCode).toBe(200);
    expect((response.json() as { assets: { id: string }[] }).assets.map((a) => a.id)).toEqual(["asset-mine"]);
  });

  it("answers 404 to someone off the project", async () => {
    for (const path of ["videos", "folders/download"]) {
      expect((await as("outsider", "GET", `/projects/project-a/${path}`)).statusCode).toBe(404);
      expect((await as("client", "GET", `/projects/project-other/${path}`)).statusCode).toBe(404);
    }
  });

  it("asks the database as often for fifty videos as for one", async () => {
    await handle.db.insert(projects).values({ id: "project-many", workspaceId: "a", name: "Many", clientId: "client-a" });
    await handle.db.insert(clientProjectAccess).values({
      id: generateId(),
      workspaceId: "a",
      clientId: "client-a",
      memberId: "m-client",
      projectId: "project-many",
    });
    await as("pm", "PUT", "/projects/project-many/member-assignments", { memberId: "m-editor", assigned: true });
    const add = async (count: number) => {
      for (let n = 0; n < count; n++) {
        await make({
          set: { projectId: "project-many" },
        }).then((asset) =>
          handle.db
            .update(versions)
            .set({ isClientVisible: true, clientDownloadEnabled: true, processingStatus: "ready" })
            .where(eq(versions.deliverableId, asset.id)),
        );
      }
    };
    const measure = async () => {
      const counts: Record<string, number> = {};
      const shown: number[] = [];
      for (const who of ["owner", "editor", "client"] as const) {
        for (const [path, key] of [["videos", "assets"], ["folders/download", "files"]] as const) {
          const spy = vi.spyOn(handle.pool, "query");
          const response = await as(who, "GET", `/projects/project-many/${path}`);
          counts[`${who} ${path}`] = spy.mock.calls.length;
          spy.mockRestore();
          expect(response.statusCode, response.body).toBe(200);
          shown.push((response.json() as Record<string, unknown[]>)[key]!.length);
        }
      }
      return { counts, shown: [...new Set(shown)] };
    };

    await add(1);
    await analyzeTestDatabase();
    const one = await measure();
    await add(49);
    await analyzeTestDatabase();
    const fifty = await measure();
    expect([one.shown, fifty.shown]).toEqual([[1], [50]]);
    // A spy that saw nothing would make the two sides equal for free.
    for (const [list, count] of Object.entries(one.counts)) expect(count, list).toBeGreaterThan(0);
    expect(fifty.counts).toEqual(one.counts);
  }, 60_000);
});

describe("task assignees", () => {
  const rowVersion = async (id: string) => (await handle.db.select().from(tasks).where(eq(tasks.id, id)))[0]!.rowVersion;

  it("POST tasks: staff create, owners and PMs assign and close", async () => {
    const task = { projectId: "project-a", title: "New" };
    expect((await as("editor", "POST", "/tasks", task)).statusCode).toBe(201);
    expect((await as("editor", "POST", "/tasks", { ...task, assigneeId: userIds.editor })).statusCode).toBe(403);
    expect((await as("outsider", "POST", "/tasks", task)).statusCode).toBe(404);
    expect((await as("tasked", "POST", "/tasks", task)).statusCode).toBe(403);
    expect((await as("client", "POST", "/tasks", task)).statusCode).toBe(403);
    expect((await as("pm", "POST", "/tasks", { ...task, assigneeId: userIds.editor })).statusCode).toBe(201);
  });

  it("PATCH tasks: sending the same assignee back is not a change", async () => {
    const patch = async (who: Who, body: object) =>
      as(who, "PATCH", "/tasks/task-mine", { expectedRowVersion: await rowVersion("task-mine"), ...body });
    expect((await patch("tasked", { title: "Renamed", assigneeId: userIds.tasked })).statusCode).toBe(200);
    expect((await patch("tasked", { assigneeId: null })).statusCode).toBe(403);
    expect((await patch("editor", { assigneeId: userIds.editor })).statusCode).toBe(403);
    expect((await patch("outsider", { title: "Taken" })).statusCode).toBe(404);
    expect((await patch("client", { title: "Taken" })).statusCode).toBe(404);
    expect((await patch("pm", { assigneeId: userIds.editor })).statusCode).toBe(200);
  });
});

describe("payable editor and version ready (D6, D7)", () => {
  const newDeliverable = async (who: Who, body: Record<string, unknown> = {}) => {
    const { deliverableId } = await finish(who, body);
    const [row] = await handle.db.select().from(deliverables).where(eq(deliverables.id, deliverableId));
    return row!;
  };

  it("pays the task's assignee when they are an editor", async () => {
    const [status] = await handle.db.select({ statusId: tasks.statusId }).from(tasks).where(eq(tasks.id, "task-a"));
    await handle.db.insert(tasks).values({
      id: "task-editor",
      workspaceId: "a",
      projectId: "project-a",
      statusId: status!.statusId,
      assigneeId: userIds.tasked,
      title: "Cut it",
    });
    expect((await newDeliverable("pm", { taskId: "task-editor" })).payableEditorId).toBe(userIds.tasked);
  });

  it("pays the uploader when there is no task and they are an editor", async () => {
    expect((await newDeliverable("editor")).payableEditorId).toBe(userIds.editor);
  });

  it("leaves it empty when the uploader is not an editor", async () => {
    expect((await newDeliverable("pm")).payableEditorId).toBeNull();
    expect((await newDeliverable("owner")).payableEditorId).toBeNull();
  });

  it("leaves it empty when the task assignee is not an editor, even if the uploader is", async () => {
    const [status] = await handle.db.select({ statusId: tasks.statusId }).from(tasks).where(eq(tasks.id, "task-a"));
    await handle.db.insert(tasks).values({
      id: "task-writer",
      workspaceId: "a",
      projectId: "project-a",
      statusId: status!.statusId,
      assigneeId: userIds.writer,
      title: "Script pass",
    });
    expect((await newDeliverable("pm", { taskId: "task-writer" })).payableEditorId).toBeNull();
  });

  it("deleting the current version makes the newest remaining ready one current and mirrors its status", async () => {
    const asset = await make({ versions: 2 });
    await handle.db.update(versions).set({ processingStatus: "ready", reviewStatus: "approved" }).where(eq(versions.id, asset.versions[0]!));
    await handle.db.update(versions).set({ processingStatus: "ready" }).where(eq(versions.id, asset.versions[1]!));
    const removed = await as("pm", "DELETE", `/videos/versions/${asset.versions[1]}`);
    expect(removed.statusCode, removed.body).toBe(200);
    const [row] = await handle.db.select().from(deliverables).where(eq(deliverables.id, asset.id));
    expect(row!.currentVersionId).toBe(asset.versions[0]);
    expect(row!.status).toBe("approved");
  });
});
