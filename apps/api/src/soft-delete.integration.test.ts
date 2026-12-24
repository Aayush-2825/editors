/**
 * Deletion that can be undone (HUB-PLAN §2.2, MASTER P3-A2): a delete keeps the
 * row and the objects, `restore` brings the item back to a live place only, and
 * only an owner, a PM or whoever deleted it may ask for that.
 */
import { randomUUID } from "node:crypto";
import {
  and,
  auditLogs,
  deliverables,
  eq,
  generateId,
  projectContainers,
  projectFiles,
  projectMemberAssignments,
  projects,
  rawAssignments,
  rawFolders,
  reviewRequests,
  tasks,
  versions,
  workflowStatuses,
  workspaces,
  shareLinks,
} from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  as,
  assign,
  giveRaw,
  makeContainer,
  makeProject,
  makeRawFile,
  makeRawFolder,
  memberOf,
  startHierarchyHarnessWith,
  userIds,
  type Who,
} from "../test/hierarchy-harness.js";
import { analyzeTestDatabase, handle, stopHarness } from "../test/fixtures.js";
import { queriesOf } from "../test/queries.js";

const storage = createFakeStorage();
beforeAll(async () => {
  await startHierarchyHarnessWith(storage);
}, 90_000);
afterAll(stopHarness);

const DAY = 24 * 60 * 60 * 1000;
const body = (response: { json: () => unknown }) => response.json() as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ok = (response: { statusCode: number; body: string }) => expect(response.statusCode, response.body).toBe(200);

const videoRow = async (id: string) => (await handle.db.select().from(deliverables).where(eq(deliverables.id, id)))[0]!;
const versionRow = async (id: string) => (await handle.db.select().from(versions).where(eq(versions.id, id)))[0]!;
const fileRow = async (id: string) => (await handle.db.select().from(projectFiles).where(eq(projectFiles.id, id)))[0]!;
const folderRow = async (id: string) => (await handle.db.select().from(rawFolders).where(eq(rawFolders.id, id)))[0]!;
const containerRow = async (id: string) => (await handle.db.select().from(projectContainers).where(eq(projectContainers.id, id)))[0]!;
const projectRow = async (id: string) => (await handle.db.select().from(projects).where(eq(projects.id, id)))[0]!;
const audited = async (action: string, targetId: string) =>
  (await handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, action), eq(auditLogs.targetId, targetId)))).length;

function expectDeleted(row: { deletedAt: Date | null; purgeAfter: Date | null; deletedById: string | null }, by: Who) {
  expect(row.deletedById).toBe(userIds[by]);
  expect(row.purgeAfter!.getTime() - row.deletedAt!.getTime()).toBe(30 * DAY);
}

/** A video with `count` ready versions, the last one current. */
async function video(projectId: string, options: { count?: number; by?: Who } = {}) {
  const { count = 1, by = "editor" } = options;
  const id = randomUUID();
  await handle.db.insert(deliverables).values({ id, workspaceId: "a", projectId, name: `Video ${id.slice(0, 8)}`, createdById: userIds[by] });
  const ids: string[] = [];
  for (let number = 1; number <= count; number++) {
    ids.push(randomUUID());
    await handle.db.insert(versions).values({
      id: ids.at(-1)!,
      workspaceId: "a",
      deliverableId: id,
      versionNumber: number,
      originalKey: `workspaces/a/uploads/${ids.at(-1)!}/original`,
      uploadedBy: userIds[by],
      processingStatus: "ready",
    });
  }
  await handle.db.update(deliverables).set({ currentVersionId: ids.at(-1)! }).where(eq(deliverables.id, id));
  return { id, versions: ids };
}

/** A project of `client-a` with the editor on it. */
async function staffed() {
  const id = await makeProject({ clientId: "client-a" });
  await assign("editor", id);
  return id;
}

describe("a deleted video", () => {
  it("keeps its row and objects, is gone for every reader by id, and comes back", async () => {
    const projectId = await staffed();
    const it_ = await video(projectId);
    const removed = vi.spyOn(storage, "deleteObjects");

    ok(await as("editor", "DELETE", `/videos/assets/${it_.id}`));
    expectDeleted(await videoRow(it_.id), "editor");
    expect(removed).not.toHaveBeenCalled();
    removed.mockRestore();
    expect((await as("pm", "GET", `/videos/versions/${it_.versions[0]}`)).statusCode).toBe(404);
    expect((await as("pm", "DELETE", `/videos/assets/${it_.id}`)).statusCode).toBe(404);

    const restored = await as("editor", "POST", `/videos/assets/${it_.id}/restore`);
    ok(restored);
    expect(body(restored)).toEqual({ restored: true, assetId: it_.id });
    expect(await videoRow(it_.id)).toMatchObject({ deletedAt: null, deletedById: null, purgeAfter: null });
    ok(await as("pm", "GET", `/videos/versions/${it_.versions[0]}`));
    expect(await audited("video.asset_restored", it_.id)).toBe(1);
    expect((await as("pm", "POST", `/videos/assets/${it_.id}/restore`)).statusCode).toBe(404);
  });

  it("is restored by an owner, a PM or the person who deleted it, and by nobody else", async () => {
    const projectId = await staffed();
    await assign("writer", projectId);
    const it_ = await video(projectId, { by: "pm" });
    ok(await as("pm", "DELETE", `/videos/assets/${it_.id}`));
    const restore = async (who: Who) => (await as(who, "POST", `/videos/assets/${it_.id}/restore`)).statusCode;
    expect(await restore("editor")).toBe(403);
    expect(await restore("writer")).toBe(403);
    expect(await restore("tasked")).toBe(404);
    expect(await restore("client")).toBe(404);
    expect((await videoRow(it_.id)).deletedAt).not.toBeNull();
    expect(await restore("owner")).toBe(200);
  });

  it("is not restored by whoever deleted it once they are off the project", async () => {
    const projectId = await staffed();
    const it_ = await video(projectId);
    ok(await as("editor", "DELETE", `/videos/assets/${it_.id}`));
    await handle.db
      .delete(projectMemberAssignments)
      .where(and(eq(projectMemberAssignments.projectId, projectId), eq(projectMemberAssignments.memberId, memberOf("editor"))));
    expect((await as("editor", "POST", `/videos/assets/${it_.id}/restore`)).statusCode).toBe(404);
  });

  it("stays deleted while the workspace is read only", async () => {
    const projectId = await staffed();
    const it_ = await video(projectId);
    ok(await as("pm", "DELETE", `/videos/assets/${it_.id}`));
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      expect((await as("pm", "POST", `/videos/assets/${it_.id}/restore`)).statusCode).toBe(403);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
  });

  it("is refused when a review request points at it, and nothing is marked", async () => {
    const projectId = await staffed();
    const it_ = await video(projectId);
    await handle.db.insert(reviewRequests).values({
      id: randomUUID(),
      workspaceId: "a",
      projectId,
      deliverableId: it_.id,
      versionId: it_.versions[0]!,
      stage: "internal",
      status: "cancelled",
      statusBefore: "draft",
      requestedBy: userIds.pm,
    });
    expect((await as("pm", "DELETE", `/videos/assets/${it_.id}`)).statusCode).toBe(403);
    expect((await as("pm", "DELETE", `/videos/versions/${it_.versions[0]}`)).statusCode).toBe(403);
    expect((await videoRow(it_.id)).deletedAt).toBeNull();
    expect((await versionRow(it_.versions[0]!)).deletedAt).toBeNull();
  });

  it("moves its task only by the videos that are left, and back", async () => {
    const projectId = await staffed();
    const statusId = `status-${generateId()}`;
    await handle.db.insert(workflowStatuses).values({ id: statusId, workspaceId: "a", label: "Doing", systemCategory: "in_progress", position: 20 });
    const taskId = generateId();
    await handle.db.insert(tasks).values({ id: taskId, workspaceId: "a", projectId, statusId, title: "Cut" });
    const it_ = await video(projectId);
    await handle.db.update(deliverables).set({ taskId }).where(eq(deliverables.id, it_.id));
    ok(await as("pm", "DELETE", `/videos/assets/${it_.id}`));
    ok(await as("pm", "POST", `/videos/assets/${it_.id}/restore`));
    expect((await videoRow(it_.id)).taskId).toBe(taskId);
  });
});

describe("a deleted version", () => {
  it("hands current to the newest one left, and takes it back", async () => {
    const projectId = await staffed();
    const it_ = await video(projectId, { count: 2 });
    const [first, second] = it_.versions as [string, string];

    const gone = await as("editor", "DELETE", `/videos/versions/${second}`);
    ok(gone);
    expect(body(gone)).toEqual({ deleted: true, versionId: second, assetDeleted: false });
    expectDeleted(await versionRow(second), "editor");
    expect((await videoRow(it_.id)).currentVersionId).toBe(first);

    const restored = await as("editor", "POST", `/videos/versions/${second}/restore`);
    ok(restored);
    expect(body(restored)).toEqual({ restored: true, versionId: second });
    expect((await videoRow(it_.id)).currentVersionId).toBe(second);
    expect(await audited("video.version_restored", second)).toBe(1);
  });

  it("leaves current alone when an older one comes back", async () => {
    const projectId = await staffed();
    const it_ = await video(projectId, { count: 2 });
    const [first, second] = it_.versions as [string, string];
    ok(await as("pm", "DELETE", `/videos/versions/${first}`));
    ok(await as("pm", "POST", `/videos/versions/${first}/restore`));
    expect((await videoRow(it_.id)).currentVersionId).toBe(second);
  });

  it("takes its video with it when it was the only one, and the video brings it back", async () => {
    const projectId = await staffed();
    const it_ = await video(projectId);
    const gone = await as("pm", "DELETE", `/videos/versions/${it_.versions[0]}`);
    expect(body(gone)).toEqual({ deleted: true, versionId: it_.versions[0], assetDeleted: true });
    expectDeleted(await videoRow(it_.id), "pm");
    expect((await versionRow(it_.versions[0]!)).deletedAt).toBeNull();
    ok(await as("pm", "POST", `/videos/assets/${it_.id}/restore`));
    ok(await as("pm", "GET", `/videos/versions/${it_.versions[0]}`));
  });

  it("cannot come back into a deleted video", async () => {
    const projectId = await staffed();
    const it_ = await video(projectId, { count: 2 });
    ok(await as("pm", "DELETE", `/videos/versions/${it_.versions[0]}`));
    ok(await as("pm", "DELETE", `/videos/assets/${it_.id}`));
    const refused = await as("pm", "POST", `/videos/versions/${it_.versions[0]}/restore`);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(body(refused).code).toBe("RESTORE_CONFLICT");
    expect((await versionRow(it_.versions[0]!)).deletedAt).not.toBeNull();
  });
});

describe("deleted raw items", () => {
  const raw = (projectId: string, rest: string) => `/projects/${projectId}/raw${rest}`;

  it("a file comes back to its folder, or to the project when the folder is gone", async () => {
    const projectId = await staffed();
    const folder = await makeRawFolder({ projectId });
    const [kept, orphan] = [
      await makeRawFile({ projectId, folderId: folder.id, by: "editor" }),
      await makeRawFile({ projectId, folderId: folder.id, by: "editor" }),
    ];
    for (const id of [kept, orphan]) ok(await as("editor", "DELETE", raw(projectId, `/files/${id}?expectedRowVersion=0`)));

    ok(await as("editor", "POST", raw(projectId, `/files/${kept}/restore`)));
    expect(await fileRow(kept)).toMatchObject({ deletedAt: null, rawFolderId: folder.id, deletedFromId: null, deletionId: null });

    ok(await as("pm", "DELETE", raw(projectId, `/folders/${folder.id}?expectedRowVersion=0`)));
    ok(await as("editor", "POST", raw(projectId, `/files/${orphan}/restore`)));
    expect(await fileRow(orphan)).toMatchObject({ deletedAt: null, rawFolderId: null });
    expect(await audited("project_file.restored", orphan)).toBe(1);
  });

  it("a folder comes back with everything of its deletion, and whose it was", async () => {
    const projectId = await staffed();
    const top = await makeRawFolder({ projectId });
    const inner = await makeRawFolder({ projectId, parent: top });
    const deep = await makeRawFolder({ projectId, parent: inner });
    const file = await makeRawFile({ projectId, folderId: deep.id });
    const earlier = await makeRawFile({ projectId, folderId: deep.id });
    ok(await as("pm", "DELETE", raw(projectId, `/files/${earlier}?expectedRowVersion=0`)));
    await giveRaw("tasked", projectId, { folder: inner.id });
    ok(await as("pm", "DELETE", raw(projectId, `/folders/${inner.id}?expectedRowVersion=0`)));

    // Only the folder that was deleted is an item of its own: not what went with it.
    for (const rest of [`/folders/${deep.id}/restore`, `/files/${file}/restore`]) {
      expect((await as("pm", "POST", raw(projectId, rest))).statusCode).toBe(404);
    }
    expect((await as("editor", "POST", raw(projectId, `/folders/${inner.id}/restore`))).statusCode).toBe(403);
    ok(await as("pm", "POST", raw(projectId, `/folders/${inner.id}/restore`)));

    expect(await folderRow(inner.id)).toMatchObject({ parentId: top.id, depth: 2, deletedAt: null, deletionId: null });
    expect(await folderRow(deep.id)).toMatchObject({ parentId: inner.id, depth: 3, deletedAt: null });
    expect(await fileRow(file)).toMatchObject({ rawFolderId: deep.id, deletedAt: null });
    expect((await fileRow(earlier)).deletedAt).not.toBeNull();
    const owners = await handle.db.select().from(rawAssignments).where(eq(rawAssignments.rawFolderId, inner.id));
    expect(owners.map((row) => row.memberId)).toEqual([memberOf("tasked")]);
    expect(await audited("raw_folder.restored", inner.id)).toBe(1);
  });

  it("a folder whose parent is gone comes back under the project, unless the name is taken", async () => {
    const projectId = await staffed();
    const top = await makeRawFolder({ projectId, name: "Day 1" });
    const inner = await makeRawFolder({ projectId, parent: top, name: "Cards" });
    ok(await as("pm", "DELETE", raw(projectId, `/folders/${inner.id}?expectedRowVersion=0`)));
    ok(await as("pm", "DELETE", raw(projectId, `/folders/${top.id}?expectedRowVersion=0`)));
    const taken = await makeRawFolder({ projectId, name: "cards" });

    const refused = await as("pm", "POST", raw(projectId, `/folders/${inner.id}/restore`));
    expect(refused.statusCode, refused.body).toBe(409);
    expect(body(refused).code).toBe("RESTORE_CONFLICT");

    await handle.db.update(rawFolders).set({ name: "other" }).where(eq(rawFolders.id, taken.id));
    ok(await as("pm", "POST", raw(projectId, `/folders/${inner.id}/restore`)));
    expect(await folderRow(inner.id)).toMatchObject({ parentId: null, depth: 1, deletedAt: null });
    expect((await folderRow(top.id)).deletedAt).not.toBeNull();
  });
});

describe("a deleted container", () => {
  const at = (id: string, rest = "") => `/hierarchy/containers/${id}${rest}`;

  it("comes back under its parent, or under the client when the parent is gone", async () => {
    const top = await makeContainer({ clientId: "client-a" });
    const inner = await makeContainer({ clientId: "client-a", parent: top });
    ok(await as("pm", "DELETE", at(inner.id, "?expectedRowVersion=0")));
    expect((await as("editor", "POST", at(inner.id, "/restore"))).statusCode).toBe(404);
    ok(await as("pm", "POST", at(inner.id, "/restore")));
    expect(await containerRow(inner.id)).toMatchObject({ parentId: top.id, depth: 2, deletedAt: null, deletedFromId: null });

    const rowVersion = (await containerRow(inner.id)).rowVersion;
    ok(await as("pm", "DELETE", at(inner.id, `?expectedRowVersion=${rowVersion}`)));
    ok(await as("pm", "DELETE", at(top.id, "?expectedRowVersion=0")));
    ok(await as("pm", "POST", at(inner.id, "/restore")));
    expect(await containerRow(inner.id)).toMatchObject({ parentId: null, depth: 1, deletedAt: null });
  });
});

describe("a deleted project", () => {
  it("is marked, not removed: its work is gone until it comes back", async () => {
    const container = await makeContainer({ clientId: "client-a" });
    const projectId = await makeProject({ clientId: "client-a", containerId: container.id });
    const it_ = await video(projectId);
    const single = await video(projectId);
    ok(await as("pm", "DELETE", `/videos/assets/${single.id}`));

    const gone = await as("pm", "DELETE", `/projects/${projectId}`);
    ok(gone);
    expect(body(gone)).toEqual({ deleted: true, projectId });
    expectDeleted(await projectRow(projectId), "pm");
    expect((await videoRow(it_.id)).deletedAt).toBeNull();
    expect((await as("pm", "GET", `/videos/versions/${it_.versions[0]}`)).statusCode).toBe(404);
    expect((await as("pm", "DELETE", `/projects/${projectId}`)).statusCode).toBe(404);
    const early = await as("pm", "POST", `/videos/assets/${single.id}/restore`);
    expect(early.statusCode, early.body).toBe(409);

    // A container holding only a deleted project is empty.
    ok(await as("pm", "DELETE", `/hierarchy/containers/${container.id}?expectedRowVersion=0`));
    ok(await as("pm", "POST", `/projects/${projectId}/restore`));
    expect(await projectRow(projectId)).toMatchObject({ deletedAt: null, containerId: null });
    ok(await as("pm", "GET", `/videos/versions/${it_.versions[0]}`));
    expect((await videoRow(single.id)).deletedAt).not.toBeNull();
    expect(await audited("project.restored", projectId)).toBe(1);
  });

  it("keeps the refusal for review history", async () => {
    const projectId = await makeProject({ clientId: "client-a" });
    const it_ = await video(projectId);
    await handle.db.insert(reviewRequests).values({
      id: randomUUID(),
      workspaceId: "a",
      projectId,
      deliverableId: it_.id,
      versionId: it_.versions[0]!,
      stage: "internal",
      status: "cancelled",
      statusBefore: "draft",
      requestedBy: userIds.pm,
    });
    const refused = await as("pm", "DELETE", `/projects/${projectId}`);
    expect(refused.statusCode).toBe(409);
    expect(body(refused).code).toBe("PROJECT_HAS_REVIEW_HISTORY");
    expect((await projectRow(projectId)).deletedAt).toBeNull();
  });
});

describe("another workspace's deleted items", () => {
  it("are 404 to restore, and stay deleted", async () => {
    const gone = { deletedAt: new Date(), purgeAfter: new Date(Date.now() + 30 * DAY) };
    await handle.db.update(projects).set(gone).where(eq(projects.id, "project-b"));
    await handle.db.update(deliverables).set(gone).where(eq(deliverables.id, "asset-b"));
    await handle.db.update(versions).set(gone).where(eq(versions.id, "version-b"));
    for (const url of ["/projects/project-b/restore", "/videos/assets/asset-b/restore", "/videos/versions/version-b/restore"]) {
      expect((await as("owner", "POST", url)).statusCode, url).toBe(404);
    }
    expect((await projectRow("project-b")).deletedAt).not.toBeNull();
    expect((await videoRow("asset-b")).deletedAt).not.toBeNull();
  });
});

describe("review findings on a deleted project", () => {
  it("cannot be claimed", async () => {
    const projectId = await makeProject({ clientId: null });
    ok(await as("pm", "DELETE", `/projects/${projectId}`));
    const response = await as("pm", "POST", `/projects/${projectId}/claim`);
    expect(response.statusCode, response.body).toBe(404);
  });

  it("records when it will be purged", async () => {
    const projectId = await makeProject({ clientId: null });
    ok(await as("pm", "DELETE", `/projects/${projectId}`));
    const [entry] = await handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, "project.deleted"), eq(auditLogs.targetId, projectId)));
    expect(entry!.metadata).toMatchObject({ purgeAfter: (await projectRow(projectId)).purgeAfter!.toISOString() });
  });

  it("shows no detail of a link to it", async () => {
    const projectId = await staffed();
    const shown = await video(projectId);
    await handle.db.update(versions).set({ isClientVisible: true }).where(eq(versions.id, shown.versions[0]!));
    const made = await as("pm", "POST", "/share-links", { scope: "folder", projectId });
    expect(made.statusCode, made.body).toBe(201);
    const [link] = await handle.db.select().from(shareLinks).where(eq(shareLinks.projectId, projectId));
    ok(await as("pm", "GET", `/share-links/${link!.id}`));
    await handle.db.update(projects).set({ deletedAt: new Date(), purgeAfter: new Date(Date.now() + 30 * DAY) }).where(eq(projects.id, projectId));
    const response = await as("pm", "GET", `/share-links/${link!.id}`);
    expect(response.statusCode, response.body).toBe(404);
  });
});

describe("the deleted lists in pages", () => {
  const gone = (ago: number) => ({ deletedAt: new Date(Date.now() - ago), purgeAfter: new Date(Date.now() + 30 * DAY) });
  async function walk(url: string, limit: number) {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const response = await as("pm", "GET", `${url}?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`);
      ok(response);
      const page = body(response) as { items: { id: string }[]; nextCursor: string | null };
      expect(page.items.length).toBeLessThanOrEqual(limit);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    return seen;
  }

  it("hand out every item once, newest first, across kinds and ties", async () => {
    const projectId = await staffed();
    const tie = gone(5_000);
    await handle.db.insert(deliverables).values([
      { id: `${projectId}-a`, workspaceId: "a", projectId, name: "A", ...gone(1_000) },
      { id: `${projectId}-b`, workspaceId: "a", projectId, name: "B", ...tie },
      { id: `${projectId}-c`, workspaceId: "a", projectId, name: "C", ...tie },
    ]);
    const folder = await makeRawFolder({ projectId });
    await handle.db.update(rawFolders).set({ ...gone(3_000), deletionId: `${projectId}-d` }).where(eq(rawFolders.id, folder.id));
    const seen = await walk(`/projects/${projectId}/deleted`, 1);
    expect(seen).toEqual([`${projectId}-a`, folder.id, `${projectId}-c`, `${projectId}-b`]);

    // The workspace list holds what other tests deleted too.
    const all = await walk("/deleted", 3);
    expect(all.length).toBeGreaterThan(3);
    expect(new Set(all).size).toBe(all.length);
  });

  it("stay readable for a manager in a read-only workspace, and for no one else", async () => {
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      ok(await as("pm", "GET", "/deleted"));
      expect((await as("editor", "GET", "/deleted")).statusCode).toBe(403);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
  });
});

describe("past its purge date", () => {
  // The purge may already have taken some of its objects.
  it("an item is neither listed nor restored", async () => {
    const projectId = await staffed();
    const it_ = await video(projectId);
    ok(await as("pm", "DELETE", `/videos/assets/${it_.id}`));
    await handle.db.update(deliverables).set({ purgeAfter: new Date(Date.now() - 1000) }).where(eq(deliverables.id, it_.id));
    expect((await as("pm", "POST", `/videos/assets/${it_.id}/restore`)).statusCode).toBe(404);
    expect(body(await as("pm", "GET", `/projects/${projectId}/deleted`)).items).toEqual([]);
  });
});

describe("query counts", () => {
  it("1 or 50 deleted items take the same number of queries, in a project and in the workspace", async () => {
    const gone = () => ({ deletedAt: new Date(), purgeAfter: new Date(Date.now() + 30 * DAY), deletedById: userIds.editor });
    const [one, many] = [await staffed(), await staffed()];
    for (const [projectId, count] of [[one, 1], [many, 50]] as const) {
      await handle.db.insert(deliverables).values(
        Array.from({ length: count }, (_, n) => ({ id: `${projectId}-${n}`, workspaceId: "a", projectId, name: `V${n}`, ...gone() })),
      );
    }
    await analyzeTestDatabase();
    const counted = (url: string, rows: (length: number) => void) =>
      queriesOf(async () => {
        const response = await as("pm", "GET", url);
        ok(response);
        rows((body(response).items as unknown[]).length);
      });
    const few = await counted(`/projects/${one}/deleted`, (length) => expect(length).toBe(1));
    expect(few).toBeGreaterThan(0);
    expect(await counted(`/projects/${many}/deleted`, (length) => expect(length).toBe(50))).toBe(few);

    // The workspace list holds projects: one, then many more of them.
    await handle.db.update(projects).set(gone()).where(eq(projects.id, one));
    let held = 0;
    const first = await counted("/deleted?limit=100", (length) => (held = length));
    await handle.db.insert(projects).values(Array.from({ length: 50 }, (_, n) => ({ id: `${one}-p${n}`, workspaceId: "a", name: `P${n}`, ...gone() })));
    await analyzeTestDatabase();
    expect(await counted("/deleted?limit=100", (length) => expect(length).toBe(held + 50))).toBe(first);
  });
});

describe("Recently deleted", () => {
  type Item = { kind: string; id: string; name: string; deletedAt: string; purgeAfter: string; deletedBy: { id: string; name: string } | null };
  const listed = async (who: Who, url: string) => {
    const response = await as(who, "GET", url);
    ok(response);
    return (body(response).items as Item[]).map((item) => `${item.kind} ${item.id}`).sort();
  };

  it("lists what the caller may restore, and nothing else", async () => {
    const projectId = await staffed();
    const mine = await video(projectId);
    const theirs = await video(projectId, { by: "pm" });
    const cut = await video(projectId, { count: 2 });
    const folder = await makeRawFolder({ projectId });
    await makeRawFile({ projectId, folderId: folder.id });
    const file = await makeRawFile({ projectId, by: "editor" });
    ok(await as("editor", "DELETE", `/videos/assets/${mine.id}`));
    ok(await as("pm", "DELETE", `/videos/assets/${theirs.id}`));
    ok(await as("editor", "DELETE", `/videos/versions/${cut.versions[0]}`));
    ok(await as("editor", "DELETE", `/projects/${projectId}/raw/files/${file}?expectedRowVersion=0`));
    ok(await as("pm", "DELETE", `/projects/${projectId}/raw/folders/${folder.id}?expectedRowVersion=0`));

    const url = `/projects/${projectId}/deleted`;
    const own = [`deliverable ${mine.id}`, `project_file ${file}`, `version ${cut.versions[0]}`].sort();
    expect(await listed("editor", url)).toEqual(own);
    expect(await listed("pm", url)).toEqual([...own, `deliverable ${theirs.id}`, `raw_folder ${folder.id}`].sort());
    expect((await as("client", "GET", url)).statusCode).toBe(404);
    expect((await as("tasked", "GET", url)).statusCode).toBe(404);
  });

  it("lists deleted projects and containers for managers", async () => {
    const container = await makeContainer({ clientId: null });
    const projectId = await makeProject({ clientId: null });
    ok(await as("pm", "DELETE", `/hierarchy/containers/${container.id}?expectedRowVersion=0`));
    ok(await as("pm", "DELETE", `/projects/${projectId}`));
    const all = await listed("owner", "/deleted");
    expect(all).toContain(`project ${projectId}`);
    expect(all).toContain(`project_container ${container.id}`);
    expect((await as("editor", "GET", "/deleted")).statusCode).toBe(403);
    expect((await as("client", "GET", "/deleted")).statusCode).toBe(403);
  });
});
