/**
 * Uploads into the raw tree (FOLDERS-V2-AND-HIERARCHY-PLAN §10): who may name a
 * folder, where the file ends up, and that it is never lost with its folder.
 */
import { randomUUID } from "node:crypto";
import { auditLogs, eq, outboxEvents, projectFileMedia, projectFiles, uploadReservations, uploadSessions } from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, stopHarness } from "../test/fixtures.js";
import { as, assign, giveRaw, giveTask, grant, makeProject, makeRawFolder, startHierarchyHarnessWith, type Who } from "../test/hierarchy-harness.js";
import { bothOrders, fileRow, folderRow, lastAudit, outcome } from "../test/raw-tree.js";

const storage = createFakeStorage();
beforeAll(() => startHierarchyHarnessWith(storage), 60_000);
afterAll(stopHarness);

let projectId: string;
async function newProject(clientId: string | null = null) {
  projectId = await makeProject({ clientId });
  await assign("editor", projectId);
  await giveTask("tasked", projectId);
  return projectId;
}
beforeEach(async () => {
  await handle.db.update(uploadSessions).set({ status: "aborted" }).where(eq(uploadSessions.status, "open"));
  await newProject();
});

const folder = (parent?: { id: string; depth: number }) => makeRawFolder({ projectId, parent });
const initiate = (over: Record<string, unknown> = {}, who: Who = "editor") =>
  as(who, "POST", "/uploads", { intent: "project_file", projectId, fileName: "clip.mov", size: 1000, projectFileKind: "raw", ...over });
/** An upload whose bytes are all there: only `complete` is missing. */
async function sent(over: Record<string, unknown> = {}, who: Who = "editor") {
  const response = await initiate(over, who);
  expect(response.statusCode, response.body).toBe(201);
  const { id, objectKey, contentType } = response.json() as { id: string; objectKey: string; contentType: string };
  storage.finalize(objectKey, { contentLength: 1000, contentType });
  return id;
}
const complete = (id: string, who: Who = "editor") => as(who, "POST", `/uploads/${id}/complete`, {});
const read = async (id: string) => ((await as("editor", "GET", `/uploads/${id}`)).json() as { result: Record<string, unknown> }).result;
const removeFolder = (id: string) => as("pm", "DELETE", `/projects/${projectId}/raw/folders/${id}?expectedRowVersion=0`);
const resultOf = (response: { json: () => unknown }) => (response.json() as { result: { projectFileId: string; relocated?: true } }).result;

describe("an upload into a folder", () => {
  it("ends up in it, and is listed there", async () => {
    const box = await folder(await folder());
    const response = await complete(await sent({ rawFolderId: box.id }));
    expect(response.statusCode, response.body).toBe(200);
    const result = resultOf(response);
    expect(result).toEqual({ kind: "project_file", projectFileId: expect.any(String) });
    expect(await fileRow(result.projectFileId)).toMatchObject({ rawFolderId: box.id, projectId, name: "clip.mov", kind: "raw" });
    const listed = (await as("editor", "GET", `/projects/${projectId}/raw?folderId=${box.id}`)).json() as { files: { id: string; media: unknown }[] };
    expect(listed.files).toMatchObject([{ id: result.projectFileId, media: { status: "pending" } }]);
    expect(await lastAudit(result.projectFileId)).toMatchObject({ action: "project_file.uploaded", metadata: { projectId, folderId: box.id } });
  });

  it("without a folder is what it was: at the raw root, and says nothing new", async () => {
    for (const over of [{}, { rawFolderId: null }]) {
      const response = await complete(await sent(over));
      expect(response.json()).toEqual({ status: "completed", actualBytes: 1000, result: { kind: "project_file", projectFileId: expect.any(String) } });
      expect(await fileRow(resultOf(response).projectFileId)).toMatchObject({ rawFolderId: null });
    }
  });

  it("names a folder for a project file only", async () => {
    const box = await folder();
    for (const over of [{ intent: "new_deliverable", newDeliverableName: "Cut" }, { intent: "new_version", targetDeliverableId: "asset-a" }]) {
      expect((await initiate({ ...over, projectFileKind: undefined, rawFolderId: box.id })).statusCode).toBe(400);
    }
  });

  it("goes to the root when its folder was deleted meanwhile, and says so each time it is asked", async () => {
    const outer = await folder();
    const box = await folder(outer);
    const id = await sent({ rawFolderId: box.id });
    // With its parent: a folder goes with the one it is in.
    expect((await removeFolder(outer.id)).statusCode).toBe(200);
    const first = await complete(id);
    const result = resultOf(first);
    expect(result).toEqual({ kind: "project_file", projectFileId: expect.any(String), relocated: true });
    const row = await fileRow(result.projectFileId);
    expect(row).toMatchObject({ rawFolderId: null, deletedAt: null });
    expect(await lastAudit(result.projectFileId)).toMatchObject({ metadata: { folderId: null, relocatedFrom: box.id } });
    expect((await complete(id)).json()).toEqual(first.json());
    expect(await read(id)).toEqual({ ...result, actualBytes: 1000 });
  });

  it("is not relocated by what happens to it or its folder afterwards", async () => {
    const box = await folder();
    const id = await sent({ rawFolderId: box.id });
    const first = await complete(id);
    expect((await removeFolder(box.id)).statusCode).toBe(200);
    expect((await complete(id)).json()).toEqual(first.json());
    expect(await read(id)).toEqual({ ...resultOf(first), actualBytes: 1000 });
  });

  it("goes to the root when its folder was purged", async () => {
    const box = await folder();
    const id = await sent({ rawFolderId: box.id });
    await handle.pool.query("DELETE FROM raw_folders WHERE id = $1", [box.id]);
    expect(resultOf(await complete(id))).toMatchObject({ relocated: true });
  });

  it("asks for a preview wherever it lands", async () => {
    const box = await folder();
    const { projectFileId } = resultOf(await complete(await sent({ rawFolderId: box.id })));
    expect(await handle.db.select().from(projectFileMedia).where(eq(projectFileMedia.projectFileId, projectFileId))).toMatchObject([{ status: "pending" }]);
    expect(await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, projectFileId))).toMatchObject([{ type: "project_file.preview_requested" }]);
  });
});

describe("who may name a folder", () => {
  const body = (response: { statusCode: number; json: () => unknown }) => [response.statusCode, response.json()];

  it("managers and the people of the project; nobody with a task or an assigned folder alone, no client", async () => {
    const box = await folder();
    await giveRaw("tasked", projectId, { folder: box.id });
    const before = (await handle.db.select().from(uploadSessions)).length;
    for (const who of ["pm", "editor"] as const) expect((await initiate({ rawFolderId: box.id }, who)).statusCode, who).toBe(201);
    expect((await initiate({ rawFolderId: box.id }, "tasked")).statusCode).toBe(403);
    expect((await initiate({ rawFolderId: box.id }, "client")).statusCode).toBe(403);
    expect((await handle.db.select().from(uploadSessions)).length).toBe(before + 2);
  });

  it("says the same of a folder of another project, a deleted one and one that never was", async () => {
    const gone = await folder();
    expect((await removeFolder(gone.id)).statusCode).toBe(200);
    const mine = projectId;
    // One the editor may see too: it is still not a folder of this project.
    await newProject();
    const elsewhere = await folder();
    await newProject();
    const hidden = await makeRawFolder({ projectId: await makeProject({ clientId: null }) });
    projectId = mine;
    const never = body(await initiate({ rawFolderId: randomUUID() }));
    expect(never[0]).toBe(404);
    const reservations = (await handle.db.select().from(uploadReservations)).length;
    for (const { id } of [gone, elsewhere, hidden]) expect(body(await initiate({ rawFolderId: id }))).toEqual(never);
    expect((await handle.db.select().from(uploadReservations)).length).toBe(reservations);
  });

  it("tells a client the same of every folder", async () => {
    await newProject("client-a");
    await grant(projectId);
    const [box, answer] = [await folder(), body(await initiate({ rawFolderId: randomUUID() }, "client"))];
    expect(body(await initiate({ rawFolderId: box.id }, "client"))).toEqual(answer);
  });

  it("asks again when it is finished: not after the project was taken away", async () => {
    const box = await folder();
    const id = await sent({ rawFolderId: box.id });
    await handle.pool.query("DELETE FROM project_member_assignments WHERE project_id = $1", [projectId]);
    expect((await complete(id)).statusCode).toBe(404);
    expect(await handle.db.select().from(projectFiles).where(eq(projectFiles.projectId, projectId))).toEqual([]);
  });
});

describe("races (§10)", () => {
  it("upload finishes × its folder is deleted: in the folder, or at the root and told; never lost", async () => {
    const [first, second] = await bothOrders(
      async () => {
        await newProject();
        const box = await folder();
        return { projectId, box, upload: await sent({ rawFolderId: box.id }) };
      },
      ({ upload }) => complete(upload),
      ({ box }) => removeFolder(box.id),
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([200, 200, 200, 200]);
    const fileOf = async ({ upload }: { upload: string }) => {
      const result = await read(upload);
      return { result, row: await fileRow(result.projectFileId as string) };
    };
    // The upload won: the file was in the folder and went with it, into the same deletion.
    const won = await fileOf(first.fixture);
    expect(won.result).not.toHaveProperty("relocated");
    expect(won.row).toMatchObject({ rawFolderId: first.fixture.box.id, deletionId: (await folderRow(first.fixture.box.id)).deletionId });
    // The deletion won: the file lives at the root.
    const lost = await fileOf(second.fixture);
    expect(lost.result).toMatchObject({ relocated: true });
    expect(lost.row).toMatchObject({ rawFolderId: null, deletedAt: null, deletionId: null });
  });

  it("holds the folder before the upload, as the lock order says", async () => {
    const box = await folder();
    const id = await sent({ rawFolderId: box.id });
    const holder = await handle.pool.connect();
    let finished: ReturnType<typeof complete> | undefined;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM raw_folders WHERE id = $1 FOR UPDATE", [box.id]);
      finished = Promise.resolve(complete(id)) as unknown as ReturnType<typeof complete>;
      await vi.waitFor(async () => {
        const { rows } = await handle.pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
        expect(rows[0].n).toBe(1);
      }, 5_000);
      // It waits for the folder and holds nothing below it.
      const session = await holder.query("SELECT status FROM upload_sessions WHERE id = $1 FOR UPDATE NOWAIT", [id]);
      expect(session.rows).toEqual([{ status: "completing" }]);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    expect(outcome(await finished!)).toBe(200);
  });

  it("two requests to finish one upload: one file", async () => {
    const id = await sent({ rawFolderId: (await folder()).id });
    const answers = await Promise.all([complete(id), complete(id)]);
    expect(answers.map(outcome)).toContain(200);
    for (const answer of answers) expect([200, "409 UPLOAD_COMPLETING"]).toContain(outcome(answer));
    expect((await handle.db.select().from(auditLogs).where(eq(auditLogs.action, "project_file.uploaded"))).filter((row) => (row.metadata as { uploadSessionId: string }).uploadSessionId === id)).toHaveLength(1);
  });
});
