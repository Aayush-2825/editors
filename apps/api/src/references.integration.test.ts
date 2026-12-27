/** `POST /references/resolve` (CANVAS-MODE-PLAN §6): shown exactly what `view` allows, and of the rest nothing at all. */
import { randomUUID } from "node:crypto";
import {
  deliverables,
  eq,
  projectFileMedia,
  projectFiles,
  projectMemberAssignments,
  projects,
  scripts,
  scriptVersions,
  tasks,
  versions,
  workspaceResources,
  workspaces,
  comments,
  storyboards,
  storyboardFrames,
  storyboardImages,
} from "@repo/db/testing";
import type { Reference, ResolvedReference } from "@repo/shared";
import type { PresignWindow, StorageClient } from "@repo/storage";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { analyzeTestDatabase, handle, stopHarness } from "../test/fixtures.js";
import { as, memberOf, startHierarchyHarnessWith, userIds, WHO, type Who } from "../test/hierarchy-harness.js";
import { queriesOf } from "../test/queries.js";

const presigned = vi.fn((key: string, life: PresignWindow) => Promise.resolve(`https://poster.test/${key}?ttl=${life.expiresIn}`));
const poster = (id: string) => `workspaces/a/derived/${id}/v1/poster.jpg`;
/** A file's id is a UUID. */
const fileIds = new Map<string, string>();
const deleted = () => ({ deletedAt: new Date(), purgeAfter: new Date(Date.now() + 86_400_000) });
const NOTHING = { available: false };
let statusId = "";

/** One of each kind in a project, by a name that must not be read by whoever may not open it. */
async function fill(project: string, mark: string) {
  const { db } = handle;
  const id = (kind: string) => `${kind}-${project}`;
  await db.insert(projects).values({ id: project, workspaceId: "a", name: `${mark} project` });
  await db.insert(tasks).values({ id: id("task"), workspaceId: "a", projectId: project, statusId, title: `${mark} task`, assigneeId: userIds.pm });
  const fileId = randomUUID();
  fileIds.set(project, fileId);
  await db.insert(projectFiles).values({ id: fileId, workspaceId: "a", projectId: project, name: `${mark} file.mp4`, kind: "raw", objectKey: `workspaces/a/raw/${fileId}`, mimeType: "video/mp4", sizeBytes: 1, uploadedBy: userIds.pm });
  await db.insert(projectFileMedia).values({ projectFileId: fileId, workspaceId: "a", status: "ready", posterKey: poster(id("file")), proxyKey: `workspaces/a/proxy/${fileId}`, durationMs: 4_000 });
  await db.insert(deliverables).values({ id: id("video"), workspaceId: "a", projectId: project, name: `${mark} video` });
  await db.insert(versions).values(
    [1, 2].map((n) => ({
      id: `${id("cut")}-${n}`, workspaceId: "a", deliverableId: id("video"), versionNumber: n, originalKey: "k", uploadedBy: userIds.pm,
      processingStatus: "ready" as const, posterKey: poster(`${id("cut")}-${n}`), durationFrames: 48, fpsNum: 24, fpsDen: 1,
    })),
  );
  await db.update(deliverables).set({ currentVersionId: `${id("cut")}-2` }).where(eq(deliverables.id, id("video")));
  await db.insert(scripts).values({ id: id("script"), workspaceId: "a", projectId: project, visibility: "project", title: `${mark} script`, plainText: `${mark} words` });
  await db.insert(scriptVersions).values({
    id: id("take"), workspaceId: "a", scriptId: id("script"), versionNumber: 1, title: `${mark} take`, label: `${mark} take`,
    content: [{ id: "b1", type: "paragraph", props: {}, children: [{ id: "b2", type: "paragraph", props: {}, children: [], content: [{ type: "text", text: `${mark} line`, styles: {} }] }] }],
  });
}
const refsOf = (project: string): Reference[] => [
  { kind: "task", id: `task-${project}` },
  { kind: "project_file", id: fileIds.get(project)! },
  { kind: "deliverable", id: `video-${project}` },
  { kind: "deliverable", id: `video-${project}`, versionId: `cut-${project}-1` },
  { kind: "script", id: `script-${project}` },
  { kind: "script", id: `script-${project}`, versionId: `take-${project}` },
  { kind: "script", id: `script-${project}`, versionId: `take-${project}`, blockId: "b2" },
];

beforeAll(async () => {
  await startHierarchyHarnessWith({ presignGetObject: presigned } as unknown as StorageClient);
  const [task] = await handle.db.select().from(tasks).where(eq(tasks.id, "task-a"));
  statusId = task!.statusId;
  await fill("mine", "Aurora");
  await fill("hidden", "Zanzibar");
  await handle.db.insert(projectMemberAssignments).values(
    (["editor", "writer"] as const).map((who) => ({ id: randomUUID(), workspaceId: "a", projectId: "mine", memberId: memberOf(who) })),
  );
  await handle.db.insert(workspaceResources).values({ id: "kit", workspaceId: "a", title: "Kit", fileName: "kit.zip", url: "https://files.test/kit.zip" });
}, 120_000);
afterAll(stopHarness);

const resolve = async (who: Who, refs: object[]): Promise<{ items: ResolvedReference[]; body: string }> => {
  const answer = await as(who, "POST", "/references/resolve", { refs });
  expect(answer.statusCode, answer.body).toBe(200);
  return { ...(answer.json() as { items: ResolvedReference[] }), body: answer.body };
};

describe("what is shown", () => {
  it("each kind in the order asked, with a poster and whether it plays, and never where the file is", async () => {
    const { items, body } = await resolve("editor", [...refsOf("mine"), { kind: "library_item", id: "kit" }]);
    expect(items).toMatchObject([
      { available: true, kind: "task", view: { id: "task-mine", projectId: "mine", title: "Aurora task", status: { label: expect.any(String) }, assignee: { name: "Person pm" }, dueAt: null } },
      { available: true, kind: "project_file", view: { name: "Aurora file.mp4", fileKind: "raw", media: "ready", durationMs: 4_000, playable: true, posterUrl: expect.stringContaining(poster("file-mine")) } },
      { available: true, kind: "deliverable", view: { name: "Aurora video", version: { id: "cut-mine-2", versionNumber: 2, durationMs: 2_000 }, playable: true, posterUrl: expect.stringContaining(poster("cut-mine-2")) } },
      { available: true, kind: "deliverable", view: { version: { id: "cut-mine-1", versionNumber: 1 }, posterUrl: expect.stringContaining(poster("cut-mine-1")) } },
      { available: true, kind: "script", view: { title: "Aurora script", productionStatus: "idea", isArchived: false, version: null, block: null } },
      { available: true, kind: "script", view: { version: { id: "take-mine", versionNumber: 1, label: "Aurora take" }, block: null } },
      { available: true, kind: "script", view: { block: { id: "b2", type: "paragraph", text: "Aurora line" } } },
      { available: true, kind: "library_item", view: { id: "kit", title: "Kit", fileName: "kit.zip" } },
    ]);
    for (const secret of ["workspaces/a/raw", "workspaces/a/proxy", "kit.zip\",\"url", "https://files.test", "originalKey", "objectKey", "yjsState"]) expect(body).not.toContain(secret);
    expect(presigned.mock.calls.every(([, life]) => life.expiresIn <= 900)).toBe(true);
  });

  it("the same in a workspace that takes no changes: this only reads", async () => {
    const before = (await resolve("editor", refsOf("mine"))).items;
    expect(before.every((item) => item.available)).toBe(true);
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      expect((await resolve("editor", refsOf("mine"))).items).toEqual(before);
      expect((await resolve("editor", refsOf("hidden"))).items.every((item) => !item.available)).toBe(true);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
  });

  it.each(WHO.filter((who) => who !== "client"))("%s: available exactly when the thing itself opens", async (who) => {
    for (const project of ["mine", "hidden"]) {
      const { items } = await resolve(who, refsOf(project));
      const opens = async (url: string) => (await as(who, "GET", url)).statusCode === 200;
      const sees = who === "owner" || who === "pm" || (project === "mine" && who !== "tasked");
      const [video, script] = [await opens(`/videos/versions/cut-${project}-1`), await opens(`/scripts/script-${project}`)];
      expect([video, script]).toEqual([sees, sees]);
      expect(items.map((item) => item.available), `${who} ${project}`).toEqual(refsOf(project).map(() => sees));
    }
  });
});

describe("a block of the script as it is being written", () => {
  /** The stored state of a document with one paragraph. */
  function stateOf(text: string) {
    const doc = new Y.Doc();
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(text)]);
    const container = new Y.XmlElement("blockContainer");
    container.setAttribute("id", "live-1");
    container.insert(0, [paragraph]);
    const group = new Y.XmlElement("blockGroup");
    group.insert(0, [container]);
    doc.getXmlFragment("document-store").insert(0, [group]);
    return Buffer.from(Y.encodeStateAsUpdate(doc));
  }
  const live = (project: string, blockId = "live-1"): Reference => ({ kind: "script", id: `script-${project}`, blockId });

  it("is read from what is stored, by whoever may open the script, and by no client", async () => {
    const { db } = handle;
    await db.update(scripts).set({ yjsStateBin: stateOf("Aurora draft") }).where(eq(scripts.id, "script-mine"));
    // The old column alone, as a script not saved since has it.
    await db.update(scripts).set({ yjsState: stateOf("Zanzibar draft").toString("base64"), yjsStateBin: null }).where(eq(scripts.id, "script-hidden"));
    const block = (text: string) => ({ available: true, kind: "script", view: { version: null, block: { id: "live-1", type: "paragraph", text } } });
    expect((await resolve("pm", [live("mine"), live("hidden")])).items).toMatchObject([block("Aurora draft"), block("Zanzibar draft")]);
    const editors = await resolve("editor", [live("mine"), live("hidden"), live("mine", "gone")]);
    expect(editors.items).toMatchObject([block("Aurora draft"), NOTHING, NOTHING]);
    expect(editors.body).not.toContain("Zanzibar");
    const client = await as("client", "POST", "/references/resolve", { refs: [live("mine")] });
    expect(client.statusCode).toBe(403);
    expect(client.body).not.toContain("Aurora");
  });

  it("is not there for a script whose stored state cannot be read", async () => {
    await handle.db.update(scripts).set({ yjsStateBin: Buffer.from([255, 255, 255, 255]) }).where(eq(scripts.id, "script-mine"));
    expect((await resolve("pm", [live("mine"), { kind: "script", id: "script-mine" }])).items).toMatchObject([NOTHING, { available: true }]);
    await handle.db.update(scripts).set({ yjsStateBin: null }).where(eq(scripts.id, "script-mine"));
  });
});

describe("what is not", () => {
  /** Hidden, deleted, of another workspace, never there, and pairs that do not belong together. */
  const unavailable = async (): Promise<Reference[]> => {
    const { db } = handle;
    const gone = randomUUID();
    await db.insert(scripts).values({ id: `gone-${gone}`, workspaceId: "a", title: "Zanzibar gone", deletedAt: new Date() });
    await db.insert(deliverables).values({ id: `gone-${gone}`, workspaceId: "a", projectId: "mine", name: "Zanzibar gone", ...deleted() });
    await db.insert(projectFiles).values({ id: gone, workspaceId: "a", projectId: "mine", name: "Zanzibar gone", kind: "raw", objectKey: `k-${gone}`, mimeType: "video/mp4", sizeBytes: 1, uploadedBy: userIds.pm, ...deleted() });
    return [
      ...refsOf("hidden"),
      { kind: "script", id: `gone-${gone}` },
      { kind: "deliverable", id: `gone-${gone}` },
      { kind: "project_file", id: gone },
      { kind: "task", id: "task-b" },
      { kind: "deliverable", id: "asset-b" },
      { kind: "script", id: "script-b" },
      { kind: "script", id: "script-b", versionId: "script-version-b" },
      { kind: "library_item", id: "resource-b" },
      ...(["task", "project_file", "library_item", "deliverable", "script"] as const).map((kind) => ({ kind, id: "nope" })),
      { kind: "deliverable", id: "video-mine", versionId: "cut-hidden-1" },
      { kind: "deliverable", id: "video-mine", versionId: "nope" },
      { kind: "script", id: "script-mine", versionId: "take-hidden" },
      { kind: "script", id: "script-mine", versionId: "take-mine", blockId: "nope" },
      // An id is one of its own kind only.
      { kind: "task", id: "script-mine" },
    ];
  };

  it("says so in the same two words whatever the reason, and signs no address for it", async () => {
    const refs = await unavailable();
    presigned.mockClear();
    const { items, body } = await resolve("editor", refs);
    expect(items).toEqual(refs.map(() => NOTHING));
    expect(body).toBe(JSON.stringify({ items: refs.map(() => NOTHING) }));
    expect(presigned).not.toHaveBeenCalled();
  });

  it("does not stop what may be seen beside it", async () => {
    const { items, body } = await resolve("writer", [refsOf("hidden")[4]!, refsOf("mine")[4]!, refsOf("hidden")[0]!]);
    expect(items.map((item) => item.available)).toEqual([false, true, false]);
    expect(body).not.toContain("Zanzibar");
  });

  it("nor a version of another video or script to someone who may see both", async () => {
    const { items } = await resolve("pm", [
      { kind: "deliverable", id: "video-mine", versionId: "cut-hidden-1" },
      { kind: "script", id: "script-mine", versionId: "take-hidden" },
      { kind: "script", id: "script-mine", versionId: "take-hidden", blockId: "b2" },
      // Asked for together with its own, each is still judged by its own pair.
      { kind: "deliverable", id: "video-hidden", versionId: "cut-hidden-1" },
      { kind: "script", id: "script-hidden", versionId: "take-hidden" },
    ]);
    expect(items.map((item) => item.available)).toEqual([false, false, false, true, true]);
  });

  it("signs a frame's picture under its workspace, and no other", async () => {
    const { db } = handle;
    const [boardId, frameId, imageId] = [randomUUID(), randomUUID(), randomUUID()];
    const thumb = `workspaces/a/storyboards/${boardId}/${imageId}/thumb.webp`;
    await db.insert(storyboards).values({ id: boardId, workspaceId: "a", projectId: "mine", title: "Board" });
    await db.insert(storyboardImages).values({ id: imageId, workspaceId: "a", storyboardId: boardId, originalObjectKey: `workspaces/a/storyboards/${boardId}/${imageId}/original`, thumbObjectKey: thumb, sizeBytes: 1, status: "ready" });
    await db.insert(storyboardFrames).values({ id: frameId, workspaceId: "a", storyboardId: boardId, position: "a0", imageId });
    const ask = async () => (await resolve("pm", [{ kind: "storyboard_frame", id: frameId }])).items;
    expect(await ask()).toMatchObject([{ view: { imageUrl: expect.stringContaining(thumb) } }]);
    await db.update(storyboardImages).set({ thumbObjectKey: thumb.replace("workspaces/a/", "workspaces/b/") }).where(eq(storyboardImages.id, imageId));
    expect(await ask()).toMatchObject([{ view: { imageUrl: null } }]);
  });

  it("nor a poster that lies in another workspace", async () => {
    await fill("poisoned", "Poisoned");
    await handle.db.update(versions).set({ posterKey: "workspaces/b/derived/x/v1/poster.jpg" }).where(eq(versions.deliverableId, "video-poisoned"));
    await handle.db.update(projectFileMedia).set({ posterKey: "workspaces/b/derived/x/poster.jpg" }).where(eq(projectFileMedia.projectFileId, fileIds.get("poisoned")!));
    const { items } = await resolve("pm", refsOf("poisoned").slice(1, 3));
    expect(items).toMatchObject([{ available: true, view: { posterUrl: null } }, { available: true, view: { posterUrl: null } }]);
  });

  it("a trashed cut is not shown, and the video falls back to none", async () => {
    await fill("trash", "Trash");
    await handle.db.update(versions).set({ processingStatus: "trashed", ...deleted() }).where(eq(versions.id, "cut-trash-2"));
    const { items } = await resolve("pm", [{ kind: "deliverable", id: "video-trash" }, { kind: "deliverable", id: "video-trash", versionId: "cut-trash-2" }]);
    expect(items).toMatchObject([{ available: true, view: { version: null, posterUrl: null, playable: false } }, NOTHING]);
    // A cut being taken away is marked first and dated after.
    await handle.db.update(versions).set({ processingStatus: "trashed" }).where(eq(versions.id, "cut-trash-1"));
    expect((await resolve("pm", [{ kind: "deliverable", id: "video-trash", versionId: "cut-trash-1" }])).items).toEqual([NOTHING]);
    await handle.db.update(deliverables).set({ currentVersionId: "cut-trash-1" }).where(eq(deliverables.id, "video-trash"));
    expect((await resolve("pm", [{ kind: "deliverable", id: "video-trash" }])).items).toMatchObject([{ available: true, view: { version: null, posterUrl: null } }]);
  });

  it("a client has no such route, and a request is 1 to 100 references that make sense", async () => {
    expect((await as("client", "POST", "/references/resolve", { refs: refsOf("mine") })).statusCode).toBe(403);
    const one = { kind: "task", id: "x" };
    for (const refs of [[], Array(101).fill(one), [{ kind: "note", id: "x" }], [{ ...one, versionId: "v" }], [{ ...one, blockId: "b" }]]) {
      expect((await as("pm", "POST", "/references/resolve", { refs })).statusCode).toBe(400);
    }
  });
});

it("a frame of a board and a note, to whoever may open what they are on", async () => {
  await fill("cards", "Cards");
  const { db } = handle;
  const [boardId, frameId, goneId, noteId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await db.insert(storyboards).values({ id: boardId, workspaceId: "a", projectId: "cards", title: "Board" });
  await db.insert(storyboardFrames).values([
    { id: frameId, workspaceId: "a", storyboardId: boardId, position: "a0", shotNumber: "1A", caption: "Cards shot", notes: "team notes" },
    { id: goneId, workspaceId: "a", storyboardId: boardId, position: "a1", deletedAt: new Date() },
  ]);
  await db.insert(comments).values({ id: noteId, workspaceId: "a", taskId: "task-cards", authorUserId: userIds.pm, body: {}, plainText: "Cards said", audience: "internal" });
  const refs = [{ kind: "storyboard_frame", id: frameId }, { kind: "comment", id: noteId }, { kind: "storyboard_frame", id: goneId }, { kind: "comment", id: "nope" }];
  const { items } = await resolve("pm", refs);
  expect(items).toEqual([
    { available: true, kind: "storyboard_frame", view: { id: frameId, storyboardId: boardId, projectId: "cards", shotNumber: "1A", caption: "Cards shot", imageUrl: null } },
    { available: true, kind: "comment", view: { id: noteId, plainText: "Cards said", authorName: expect.any(String) } },
    NOTHING,
    NOTHING,
  ]);
  // Someone who is not on the project is told the same of all four.
  expect((await resolve("editor", refs)).items).toEqual(refs.map(() => NOTHING));
});

it("a hundred references of every kind cost as many queries as one of each", async () => {
  await fill("busy", "Busy");
  const { db } = handle;
  const many = Array.from({ length: 24 }, (_, n) => `many-${n}`);
  await db.insert(tasks).values(many.map((id) => ({ id, workspaceId: "a", projectId: "busy", statusId, title: id })));
  await db.insert(scripts).values(many.map((id) => ({ id, workspaceId: "a", projectId: "busy", title: id })));
  await db.insert(deliverables).values(many.map((id) => ({ id, workspaceId: "a", projectId: "busy", name: id })));
  await db.insert(workspaceResources).values(many.map((id) => ({ id, workspaceId: "a", title: id, fileName: id, url: "https://x.test" })));
  await analyzeTestDatabase();
  const kinds = ["task", "script", "deliverable", "library_item"] as const;
  const few = kinds.map((kind) => ({ kind, id: "many-0" }));
  const all = kinds.flatMap((kind) => many.map((id) => ({ kind, id })));
  const cost = (refs: object[]) => queriesOf(async () => expect((await resolve("pm", refs)).items.every((item) => item.available)).toBe(true));
  const fewCost = await cost(few);
  expect(fewCost).toBeGreaterThan(0);
  expect(await cost(all)).toBe(fewCost);
});
