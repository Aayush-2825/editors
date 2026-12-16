/**
 * A5.3b PR 2: who may upload, list, archive and delete videos, and who may name
 * a task assignee. One denial per route, and list cost that does not grow.
 */
import {
  auditLogs,
  clientProjectAccess,
  deliverables,
  editorLedgerEntries,
  eq,
  generateId,
  projects,
  reviewRequests,
  tasks,
  uploadReservations,
  users,
  versions,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app, handle, PASSWORD, startHarnessWith, stopHarness } from "../test/fixtures.js";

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

const storage = {
  createMultipartUpload: async () => ({ uploadId: generateId() }),
  presignUploadPart: async () => "https://signed.test/part",
  completeMultipartUpload: async () => undefined,
  headObject: async () => ({ contentLength: 10 }),
  abortMultipartUpload: async () => undefined,
  presignGetObject: async () => "https://signed.test/get",
  deleteObjects: async () => undefined,
} as unknown as StorageClient;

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
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: HEADERS,
      payload: { name: who, email, password: PASSWORD },
    });
    const [user] = await db.update(users).set({ emailVerified: true }).where(eq(users.email, email)).returning();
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
}, 60_000);
afterAll(stopHarness);
beforeEach(async () => {
  await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
});

const as = (who: Who, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { ...HEADERS, cookie: cookies[who] },
    ...(payload ? { payload } : {}),
  });

const upload = (who: Who, body: object = {}) =>
  as(who, "POST", "/videos/upload/initiate", {
    projectId: "project-a",
    title: "Cut",
    fileName: "cut.mp4",
    fileSizeBytes: 10,
    ...body,
  });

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
      originalKey: "a/made.mp4",
      uploadedBy: userIds[options.uploader ?? "pm"],
    });
  }
  await handle.db.update(deliverables).set({ currentVersionId: ids.at(-1)! }).where(eq(deliverables.id, id));
  return { id, versions: ids };
}

const exists = async (assetId: string) =>
  (await handle.db.select().from(deliverables).where(eq(deliverables.id, assetId))).length === 1;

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
    for (const [who, shared] of [["editor", false], ["writer", false], ["pm", true], ["owner", true]] as const) {
      const response = await upload(who, { isClientVisible: true });
      expect(response.statusCode).toBe(201);
      const { versionId } = response.json() as { versionId: string };
      const [row] = await handle.db.select().from(versions).where(eq(versions.id, versionId));
      expect([who, row!.isClientVisible]).toEqual([who, shared]);
    }
  });

  it("checks role and project on parts, complete and abort", async () => {
    const started = await upload("editor", { assetId: "asset-a" });
    const { reservationId } = started.json() as { reservationId: string };
    const calls = [
      [`/videos/upload/${reservationId}/parts`, { partNumbers: [1] }],
      [`/videos/upload/${reservationId}/complete`, { parts: [{ partNumber: 1, eTag: "e" }] }],
      [`/videos/upload/${reservationId}/abort`, undefined],
    ] as const;
    for (const [url, body] of calls) {
      expect([url, (await as("outsider", "POST", url, body)).statusCode]).toEqual([url, 404]);
      expect([url, (await as("tasked", "POST", url, body)).statusCode]).toEqual([url, 404]);
      expect([url, (await as("client", "POST", url, body)).statusCode]).toEqual([url, 403]);
    }
    const [row] = await handle.db.select().from(uploadReservations).where(eq(uploadReservations.id, reservationId));
    expect(row!.status).toBe("reserved");
    expect((await as("editor", "POST", calls[0][0], calls[0][1])).statusCode).toBe(200);

    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    const locked = await as("editor", "POST", calls[0][0], calls[0][1]);
    expect(locked.statusCode).toBe(403);
    expect(locked.json()).toMatchObject({ reason: "read_only" });
  });

  it("lets only the uploader, an owner or a PM finish or abort it", async () => {
    const start = async () =>
      ((await upload("editor", { assetId: "asset-a" })).json() as { reservationId: string }).reservationId;
    const reservationId = await start();
    const url = (step: string) => `/videos/upload/${reservationId}/${step}`;
    // The writer is on the project and may upload, but this upload is not theirs.
    for (const [step, body] of [
      ["parts", { partNumbers: [1] }],
      ["complete", { parts: [{ partNumber: 1, eTag: "e" }] }],
      ["abort", undefined],
    ] as const) {
      expect([step, (await as("writer", "POST", url(step), body)).statusCode]).toEqual([step, 403]);
    }
    const [row] = await handle.db.select().from(uploadReservations).where(eq(uploadReservations.id, reservationId));
    expect(row!.status).toBe("reserved");

    expect((await as("editor", "POST", url("complete"), { parts: [{ partNumber: 1, eTag: "e" }] })).statusCode).toBe(200);
    for (const who of ["editor", "pm", "owner"] as const) {
      expect([who, (await as(who, "POST", `/videos/upload/${await start()}/abort`)).statusCode]).toEqual([who, 200]);
    }
  });

  it("after delivery, refuses parts but still aborts", async () => {
    const asset = await make();
    const started = await upload("editor", { assetId: asset.id });
    const { reservationId } = started.json() as { reservationId: string };
    await handle.db.update(deliverables).set({ deliveredAt: new Date() }).where(eq(deliverables.id, asset.id));

    const parts = await as("editor", "POST", `/videos/upload/${reservationId}/parts`, { partNumbers: [1] });
    expect(parts.statusCode).toBe(409);
    expect(parts.json()).toMatchObject({ code: "DELIVERABLE_DELIVERED" });
    expect((await as("editor", "POST", `/videos/upload/${reservationId}/abort`)).statusCode).toBe(200);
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

    expect((await archive("pm", asset.id, before!.rowVersion + 1)).statusCode).toBe(403);
    expect((await upload("editor", { assetId: asset.id })).statusCode).toBe(403);
  });
});

describe("delete refusals", () => {
  /** Both the deliverable and its current version are kept. */
  async function expectKept(asset: { id: string; versions: string[] }) {
    for (const url of [`/videos/assets/${asset.id}`, `/videos/versions/${asset.versions.at(-1)!}`]) {
      const response = await as("owner", "DELETE", url);
      expect([url, response.statusCode]).toEqual([url, 403]);
      expect(response.json()).toMatchObject({ reason: "state" });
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
    await expectKept(asset);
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
    const one = await measure();
    await add(49);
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
  const newDeliverable = async (who: Who, body: object = {}) => {
    const response = await upload(who, body);
    expect(response.statusCode).toBe(201);
    const { assetId } = response.json() as { assetId: string };
    const [row] = await handle.db.select().from(deliverables).where(eq(deliverables.id, assetId));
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

  it("a finished upload with nothing to encode becomes the current version and supersedes the previous one", async () => {
    const asset = await make({ versions: 1 });
    await handle.db.update(versions).set({ processingStatus: "ready" }).where(eq(versions.id, asset.versions[0]!));
    const started = await upload("pm", { assetId: asset.id, fileName: "notes.pdf" });
    expect(started.statusCode).toBe(201);
    const { reservationId, versionId } = started.json() as { reservationId: string; versionId: string };

    const done = await as("pm", "POST", `/videos/upload/${reservationId}/complete`, {
      parts: [{ partNumber: 1, eTag: "e" }],
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ transcodeStatus: "ready" });

    const [row] = await handle.db.select().from(deliverables).where(eq(deliverables.id, asset.id));
    expect(row!.currentVersionId).toBe(versionId);
    const [old] = await handle.db.select().from(versions).where(eq(versions.id, asset.versions[0]!));
    expect(old!.reviewStatus).toBe("superseded");
  });

  it("concurrent initiates on one deliverable get distinct version numbers", async () => {
    const asset = await make({ versions: 1 });
    const results = await Promise.all(
      Array.from({ length: 4 }, () => upload("pm", { assetId: asset.id, fileName: "notes.pdf" })),
    );
    expect(results.map((r) => r.statusCode)).toEqual([201, 201, 201, 201]);
    const numbers = results.map((r) => (r.json() as { versionNumber: number }).versionNumber).sort();
    expect(numbers).toEqual([2, 3, 4, 5]);
  });

  it("concurrent completes of two non-video versions of one deliverable both finish, the newest current", async () => {
    const asset = await make({ versions: 1 });
    await handle.db.update(versions).set({ processingStatus: "ready" }).where(eq(versions.id, asset.versions[0]!));
    const started = await Promise.all(
      [1, 2].map(() => upload("pm", { assetId: asset.id, fileName: "notes.pdf" })),
    );
    const bodies = started.map((r) => r.json() as { reservationId: string; versionId: string; versionNumber: number });
    const done = await Promise.all(
      bodies.map((b) =>
        as("pm", "POST", `/videos/upload/${b.reservationId}/complete`, { parts: [{ partNumber: 1, eTag: "e" }] }),
      ),
    );
    expect(done.map((r) => r.statusCode)).toEqual([200, 200]);
    const newest = bodies.reduce((a, b) => (a.versionNumber > b.versionNumber ? a : b));
    const [row] = await handle.db.select().from(deliverables).where(eq(deliverables.id, asset.id));
    expect(row!.currentVersionId).toBe(newest.versionId);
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
