/**
 * The purge (HUB-PLAN §6): what was deleted long enough ago goes, its objects
 * first and then its row. A row whose objects could not be deleted stays.
 */
import { randomUUID } from "node:crypto";
import { purgeWorkspace } from "@repo/commands";
import {
  auditLogs,
  createRepository,
  reviewRequests,
  type ScopedRepository,
  createTestDatabase,
  deliverables,
  eq,
  projectContainers,
  projectFileMedia,
  projectFiles,
  projects,
  rawFolders,
  scripts,
  scriptVersions,
  shareLinks,
  users,
  versions,
  workspaces,
  type DbClientHandle,
  type TestDatabase,
} from "@repo/db/testing";
import { createFakeStorage, type FakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runPurge } from "./purge-worker.js";

let database: TestDatabase;
let handle: DbClientHandle;
let storage: FakeStorage;

const DAY = 86_400_000;
const expired = () => ({ deletedAt: new Date(Date.now() - 31 * DAY), purgeAfter: new Date(Date.now() - DAY) });
const waiting = () => ({ deletedAt: new Date(), purgeAfter: new Date(Date.now() + 29 * DAY) });
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const original = (id: string) => `workspaces/a/uploads/${id}/original`;
const playlist = (id: string) => `workspaces/a/derived/${id}/p1/master.m3u8`;
const segment = (id: string) => `workspaces/a/derived/${id}/p1/720p/seg0.ts`;
const objectsOf = (id: string) => [original(id), playlist(id), segment(id)];
const store = (...keys: string[]) => keys.forEach((key) => storage.finalize(key));

async function video(id: string, versionIds: [string, object?][], over: object = {}, projectId = "p") {
  await handle.db.insert(deliverables).values({ id, workspaceId: "a", projectId, name: id, ...over });
  for (const [index, [versionId, state]] of versionIds.entries()) {
    await handle.db.insert(versions).values({
      id: versionId,
      workspaceId: "a",
      deliverableId: id,
      versionNumber: index + 1,
      originalKey: original(versionId),
      hlsMasterKey: playlist(versionId),
      uploadedBy: "u",
      ...state,
    });
    store(...objectsOf(versionId));
  }
  await handle.db.update(deliverables).set({ currentVersionId: versionIds.at(-1)![0] }).where(eq(deliverables.id, id));
}

async function file(n: number, over: object = {}, projectId = "p") {
  const id = uuid(n);
  await handle.db.insert(projectFiles).values({
    id,
    workspaceId: "a",
    projectId,
    name: `${n}.mov`,
    kind: "raw",
    mimeType: "video/quicktime",
    sizeBytes: 1,
    objectKey: original(id),
    uploadedBy: "u",
    ...over,
  });
  const proxy = `workspaces/a/derived/${id}/p1/proxy.mp4`;
  await handle.db.insert(projectFileMedia).values({ projectFileId: id, workspaceId: "a", status: "ready", proxyKey: proxy });
  store(original(id), proxy);
  return id;
}

const idsIn = async (table: typeof deliverables | typeof versions | typeof projectFiles | typeof rawFolders | typeof projects | typeof projectContainers) =>
  (await handle.db.select({ id: table.id }).from(table)).map((row) => row.id).sort();
const left = () => [...storage.objects.keys()].sort();

beforeAll(async () => {
  database = await createTestDatabase("purge");
  handle = database.runtime;
  await handle.db.insert(users).values({ id: "u", name: "Maya", email: "maya@starship.test" });
  await handle.db.insert(workspaces).values({ id: "a", name: "a", slug: "a" });
}, 60_000);
afterAll(() => database?.drop());

// The audit log is append-only, so it is read by target and never cleared.
beforeEach(async () => {
  storage = createFakeStorage();
  await handle.db.delete(projects);
  await handle.db.delete(projectContainers);
  await handle.db.insert(projects).values({ id: "p", workspaceId: "a", name: "P" });
});

describe("the purge", () => {
  it("removes an expired video with its objects, and nothing that is live or still waiting", async () => {
    await video("gone", [["v-gone", undefined]], expired());
    await video("waiting", [["v-waiting", undefined]], waiting());
    await video("live", [["v-live", undefined]]);

    expect(await runPurge(handle.db, storage)).toEqual({ purged: 1, failed: 0 });

    expect(await idsIn(deliverables)).toEqual(["live", "waiting"]);
    expect(left()).toEqual([...objectsOf("v-live"), ...objectsOf("v-waiting")].sort());
    const [audit] = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, "gone"));
    expect(audit).toMatchObject({ action: "media.purged", targetType: "video_asset", targetId: "gone", actorUserId: null });
    expect(audit!.metadata).toMatchObject({ actor: { kind: "system", id: "media_purge" }, projectId: "p" });
  });

  it("deletes the objects while the row is still there, and keeps the row when that fails", async () => {
    await video("stuck", [["v-stuck", undefined]], expired());
    await video("gone", [["v-gone", undefined]], expired());
    const real = storage.deleteObjects.bind(storage);
    const rowsSeen: number[] = [];
    storage.deleteObjects = async (keys) => {
      rowsSeen.push((await handle.db.select().from(versions)).filter((row) => keys.includes(row.originalKey)).length);
      if (keys.includes(original("v-stuck"))) throw new Error("storage is down");
      await real(keys);
    };

    expect(await runPurge(handle.db, storage)).toEqual({ purged: 1, failed: 1 });
    expect(rowsSeen).toEqual([1, 1]);
    expect(await idsIn(deliverables)).toEqual(["stuck"]);
    expect(await idsIn(versions)).toEqual(["v-stuck"]);

    storage.deleteObjects = real;
    expect(await runPurge(handle.db, storage)).toEqual({ purged: 1, failed: 0 });
    expect(await idsIn(deliverables)).toEqual([]);
    expect(left()).toEqual([]);
  });

  it("takes the objects between two transactions, and only then deletes the row", async () => {
    await handle.db.insert(projects).values({ id: "old", workspaceId: "a", name: "Old", ...expired() });
    await video("gone", [["v-gone", undefined]], expired());
    await video("live", [["v-1", expired()], ["v-2", undefined]]);
    await file(5, { ...expired(), deletionId: "d5" });

    const steps: string[] = [];
    const repo = createRepository(handle.db).systemScope("a", "purge order test");
    const watched = new Proxy(repo, {
      get: (target, key) =>
        key !== "transaction"
          ? Reflect.get(target, key)
          : (work: (tx: ScopedRepository) => Promise<unknown>) =>
              target.transaction(async (tx) => {
                steps.push("begin");
                const result = await work(
                  new Proxy(tx, {
                    get: (inner, name) =>
                      name !== "delete"
                        ? Reflect.get(inner, name)
                        : (table: Parameters<ScopedRepository["delete"]>[0]) => {
                            steps.push("row");
                            return inner.delete(table);
                          },
                  }),
                );
                steps.push("end");
                return result;
              }),
    });
    await purgeWorkspace(watched, async () => void steps.push("objects"));

    // Project, video, version, raw deletion: each reads, lets go, takes the objects, reads again.
    const items = steps.join(" ").split(/ (?=begin end objects)/);
    expect(items).toHaveLength(4);
    for (const item of items) expect(item).toMatch(/^begin end objects begin (row )+end$/);
  });

  it("keeps an item that gained a file while its objects were going, and takes it all the next run", async () => {
    await video("gone", [["v-gone", undefined]], expired());
    const real = storage.deleteObjects.bind(storage);
    const late = "workspaces/a/derived/v-gone/late.jpg";
    storage.deleteObjects = async (keys) => {
      await real(keys);
      storage.deleteObjects = real;
      // A job that was still running: a new object, named by the row.
      storage.finalize(late);
      await handle.db.update(versions).set({ posterKey: late }).where(eq(versions.id, "v-gone"));
    };

    expect(await runPurge(handle.db, storage)).toEqual({ purged: 0, failed: 0 });
    expect(await idsIn(deliverables)).toEqual(["gone"]);

    expect(await runPurge(handle.db, storage)).toEqual({ purged: 1, failed: 0 });
    expect(await idsIn(deliverables)).toEqual([]);
    expect(left()).toEqual([]);
  });

  it("keeps the row of an item that is no longer due when it looks again", async () => {
    await video("moved", [["v-moved", undefined]], expired());
    storage.deleteObjects = async () => {
      await handle.db.update(deliverables).set({ purgeAfter: waiting().purgeAfter }).where(eq(deliverables.id, "moved"));
    };

    expect(await runPurge(handle.db, storage)).toEqual({ purged: 0, failed: 0 });
    expect(await idsIn(deliverables)).toEqual(["moved"]);
  });

  it("takes nothing until an hour after it fell due, for the API's clock", async () => {
    const since = (minutes: number) => ({ deletedAt: new Date(Date.now() - 31 * DAY), purgeAfter: new Date(Date.now() - minutes * 60_000) });
    await video("just", [["v-just", undefined]], since(55));
    await video("past", [["v-past", undefined]], since(65));

    expect(await runPurge(handle.db, storage)).toEqual({ purged: 1, failed: 0 });
    expect(await idsIn(deliverables)).toEqual(["just"]);
  });

  it("keeps a deleted version that has review history, objects and all", async () => {
    await video("live", [["v-1", expired()], ["v-2", undefined]]);
    await video("other", [["v-old", expired()], ["v-new", undefined]]);
    const request = (deliverableId: string, versionId: string) => ({
      id: randomUUID(), workspaceId: "a", projectId: "p", deliverableId, versionId,
      stage: "internal" as const, status: "cancelled" as const, statusBefore: "draft" as const, requestedBy: "u", closedAt: new Date(),
    });
    await handle.db.insert(reviewRequests).values([request("live", "v-1"), request("other", "v-new")]);

    expect(await runPurge(handle.db, storage)).toEqual({ purged: 1, failed: 1 });

    expect(await idsIn(versions)).toEqual(["v-1", "v-2", "v-new"]);
    expect(left()).toEqual([...objectsOf("v-1"), ...objectsOf("v-2"), ...objectsOf("v-new")].sort());
    await handle.db.delete(reviewRequests);
  });

  it("removes one expired version and leaves its video", async () => {
    await video("live", [["v-1", expired()], ["v-2", undefined]]);
    await runPurge(handle.db, storage);
    expect(await idsIn(versions)).toEqual(["v-2"]);
    expect(left()).toEqual(objectsOf("v-2").sort());
  });

  it("removes an expired project with everything under it", async () => {
    await handle.db.insert(projects).values({ id: "old", workspaceId: "a", name: "Old", ...expired() });
    await video("inside", [["v-in", undefined], ["v-in-deleted", waiting()]], {}, "old");
    await handle.db.insert(rawFolders).values({ id: uuid(50), workspaceId: "a", projectId: "old", depth: 1, name: "A" });
    await file(1, { rawFolderId: uuid(50) }, "old");
    await handle.db.insert(shareLinks).values({ id: "link", workspaceId: "a", scopeType: "deliverable", deliverableId: "inside", tokenHash: "h" });
    await video("elsewhere", [["v-kept", undefined]]);

    expect(await runPurge(handle.db, storage)).toEqual({ purged: 1, failed: 0 });

    expect(await idsIn(projects)).toEqual(["p"]);
    expect(await idsIn(deliverables)).toEqual(["elsewhere"]);
    expect(await idsIn(projectFiles)).toEqual([]);
    expect(left()).toEqual(objectsOf("v-kept").sort());
  });

  it("keeps a project whose script was reviewed, objects and all", async () => {
    await handle.db.update(projects).set(expired()).where(eq(projects.id, "p"));
    await video("d", [["v-kept", undefined]], {}, "p");
    await handle.db.insert(scripts).values({ id: "s", workspaceId: "a", projectId: "p", title: "Reviewed" });
    await handle.db.insert(scriptVersions).values({ id: "sv", workspaceId: "a", scriptId: "s", versionNumber: 1, title: "S", label: "v1" });
    await handle.db.insert(reviewRequests).values({
      id: uuid(900), workspaceId: "a", projectId: "p", subjectKind: "script_version", scriptId: "s", scriptVersionId: "sv",
      stage: "internal", status: "approved", statusBefore: "draft", requestedBy: "u",
    });

    expect(await runPurge(handle.db, storage)).toEqual({ purged: 0, failed: 1 });
    expect(await idsIn(projects)).toEqual(["p"]);
    expect(left()).toEqual(objectsOf("v-kept").sort());

    await handle.db.delete(reviewRequests).where(eq(reviewRequests.id, uuid(900)));
    await handle.db.delete(scripts);
  });

  it("keeps a project that holds nothing but a reviewed script, and asks for no object to go", async () => {
    await handle.db.update(projects).set(expired()).where(eq(projects.id, "p"));
    await handle.db.insert(scripts).values({ id: "s", workspaceId: "a", projectId: "p", title: "Reviewed" });
    await handle.db.insert(scriptVersions).values({ id: "sv", workspaceId: "a", scriptId: "s", versionNumber: 1, title: "S", label: "v1" });
    await handle.db.insert(reviewRequests).values({
      id: uuid(901), workspaceId: "a", projectId: "p", subjectKind: "script_version", scriptId: "s", scriptVersionId: "sv",
      stage: "internal", status: "cancelled", statusBefore: "draft", requestedBy: "u", closedAt: new Date(),
    });
    let calls = 0;
    const repo = createRepository(handle.db).systemScope("a", "script-only purge test");

    await purgeWorkspace(repo, async () => void (calls += 1));

    expect(calls).toBe(0);
    expect(await idsIn(projects)).toEqual(["p"]);
    expect((await handle.db.select().from(scripts)).map((row) => row.id)).toEqual(["s"]);

    // Without the review the same project goes, so it is the review that kept it.
    await handle.db.delete(reviewRequests).where(eq(reviewRequests.id, uuid(901)));
    await purgeWorkspace(repo, async () => void (calls += 1));
    expect(await idsIn(projects)).toEqual([]);
  });

  it("removes a deleted folder with what went with it, and a single deleted file", async () => {
    const [top, below] = [uuid(60), uuid(61)];
    const gone = { ...expired(), deletionId: "d1" };
    await handle.db.insert(rawFolders).values({ id: top, workspaceId: "a", projectId: "p", depth: 1, name: "Top", ...gone });
    await handle.db.insert(rawFolders).values({ id: below, workspaceId: "a", projectId: "p", depth: 2, parentId: top, name: "Below", ...gone });
    await file(2, { rawFolderId: below, ...gone });
    await file(3, { ...expired(), deletionId: "d2" });
    const kept = await file(4, { ...waiting(), deletionId: "d3" });

    expect(await runPurge(handle.db, storage)).toEqual({ purged: 2, failed: 0 });

    expect(await idsIn(rawFolders)).toEqual([]);
    expect(await idsIn(projectFiles)).toEqual([kept]);
    expect(left()).toEqual([`workspaces/a/derived/${kept}/p1/proxy.mp4`, original(kept)].sort());
  });

  it("removes expired containers from the deepest up, and keeps one a deleted project still names", async () => {
    const [outer, inner, held] = [uuid(70), uuid(71), uuid(72)];
    const box = { workspaceId: "a", clientId: null };
    await handle.db.insert(projectContainers).values({ ...box, id: outer, depth: 1, name: "Outer", ...expired() });
    await handle.db.insert(projectContainers).values({ ...box, id: inner, depth: 2, parentId: outer, name: "Inner", ...expired() });
    await handle.db.insert(projectContainers).values({ ...box, id: held, depth: 1, name: "Held", ...expired() });
    await handle.db.insert(projects).values({ id: "still", workspaceId: "a", name: "Still", containerId: held, ...waiting() });

    expect(await runPurge(handle.db, storage)).toEqual({ purged: 2, failed: 0 });
    expect(await idsIn(projectContainers)).toEqual([held]);
  });

  it("never deletes outside the workspace's own keys", async () => {
    await video("gone", [["v-gone", undefined]], expired());
    await handle.db.update(versions).set({ posterKey: "workspaces/b/derived/x/p1/poster.jpg" }).where(eq(versions.id, "v-gone"));
    store("workspaces/b/derived/x/p1/poster.jpg");
    await runPurge(handle.db, storage);
    expect(left()).toEqual(["workspaces/b/derived/x/p1/poster.jpg"]);
  });
});
