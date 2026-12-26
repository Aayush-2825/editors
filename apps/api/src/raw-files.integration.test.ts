/**
 * Tree B, files and assignments (FOLDERS-V2-AND-HIERARCHY-PLAN §8–§12): what each
 * change does and refuses, who may, and its races in both orders.
 */
import { randomUUID } from "node:crypto";
import { and, auditLogs, eq, projectFileMedia, projectMemberAssignments, rawAssignments, tasks, users, workspaceMembers, workspaces } from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, inviteUser, snapshot, stopHarness } from "../test/fixtures.js";
import {
  as,
  assign,
  emailKeys,
  giveRaw,
  giveTask,
  grant,
  makeProject,
  makeRawFile,
  makeRawFolder,
  memberOf,
  startHierarchyHarnessWith,
  userIds,
  type Who,
} from "../test/hierarchy-harness.js";
import { bothOrders, expectSoundRaw, fileRow, folderRow, lastAudit, outcome } from "../test/raw-tree.js";

const storage = createFakeStorage();
beforeAll(() => startHierarchyHarnessWith(storage), 60_000);
afterAll(stopHarness);

let projectId: string;
/** A project of the editor and the writer, where `tasked` has a task. */
async function newProject(clientId: string | null = null) {
  projectId = await makeProject({ clientId });
  await assign("editor", projectId);
  await assign("writer", projectId);
  await giveTask("tasked", projectId);
  return projectId;
}
beforeEach(async () => void (await newProject()));

const file = (folderId: string | null = null, name?: string, by?: Who) =>
  makeRawFile({ projectId, folderId, ...(name ? { name } : {}), ...(by ? { by } : {}) });
const folder = (parent?: { id: string; depth: number }, name?: string) => makeRawFolder({ projectId, parent, name });
const at = (rest: string) => `/projects/${projectId}/raw${rest}`;
const rename = (id: string, name: string, expectedRowVersion = 0, who: Who = "pm") =>
  as(who, "PATCH", at(`/files/${id}`), { name, expectedRowVersion });
const remove = (id: string, expectedRowVersion = 0, who: Who = "pm") =>
  as(who, "DELETE", at(`/files/${id}?expectedRowVersion=${expectedRowVersion}`));
const move = (ids: string[], folderId: string | null, who: Who = "pm", expectedRowVersion = 0) =>
  as(who, "POST", at("/files/move"), { files: ids.map((id) => ({ id, expectedRowVersion })), folderId });
const removeFolder = (id: string) => as("pm", "DELETE", at(`/folders/${id}?expectedRowVersion=0`));
type Target = { kind: "folder" | "file"; id: string };
const give = (targets: Target[], change: { add?: string[]; remove?: string[] }, who: Who = "pm") =>
  as(who, "PUT", at("/assignments"), { targets, ...change });
const owners = async (target: Target) =>
  (
    await handle.db
      .select({ memberId: rawAssignments.memberId })
      .from(rawAssignments)
      .where(target.kind === "folder" ? eq(rawAssignments.rawFolderId, target.id) : eq(rawAssignments.projectFileId, target.id))
  )
    .map((row) => row.memberId)
    .sort();
const names = (response: { json: () => unknown }) => (response.json() as { files: { name: string }[] }).files.map((row) => row.name).sort();

describe("a file", () => {
  it("is renamed as the caller saw it, with a clean name", async () => {
    const inside = await folder();
    const id = await file(inside.id, "old.mov");
    expect((await rename(id, "  a/b\u0007.mov ")).json()).toEqual({ file: { id, folderId: inside.id, name: "a-b.mov", rowVersion: 1 } });
    expect(await lastAudit(id)).toMatchObject({
      action: "project_file.renamed",
      targetType: "project_file",
      metadata: { projectId, from: "old.mov", to: "a-b.mov" },
    });
    const stale = await rename(id, "c.mov");
    expect([outcome(stale), stale.json()]).toMatchObject(["409 STALE_RESOURCE", { current: { id, name: "a-b.mov", rowVersion: 1 } }]);
    for (const name of [" ", "", "x".repeat(201)]) expect((await rename(id, name, 1)).statusCode, name).toBe(400);
    expect((await rename(id, "a-b.mov", 1)).json()).toMatchObject({ file: { rowVersion: 1 } });
    // Never a path: the same rule as for an upload.
    expect((await rename(id, "../..", 1)).json()).toMatchObject({ file: { name: "-.." } });
  });

  it("is deleted for thirty days, remembers its folder, and is gone everywhere", async () => {
    const inside = await folder();
    const id = await file(inside.id);
    await giveRaw("tasked", projectId, { file: id });
    expect(outcome(await remove(id, 2))).toBe("409 STALE_RESOURCE");
    const before = Date.now();
    expect((await remove(id)).json()).toEqual({ deleted: true, fileId: id });
    const row = await fileRow(id);
    expect(row).toMatchObject({ rawFolderId: null, deletedFromId: inside.id, deletedById: userIds.pm, rowVersion: 1, deletionId: expect.any(String) });
    expect(Math.round((row.purgeAfter!.getTime() - before) / 86_400_000)).toBe(30);
    expect(await lastAudit(id)).toMatchObject({ action: "project_file.deleted", metadata: { projectId, name: row.name, folderId: inside.id } });
    for (const who of ["pm", "tasked"] as const) {
      expect((await as(who, "GET", at(`/files/${id}/download`))).statusCode).toBe(404);
      expect(names(await as(who, "GET", at("")))).toEqual([]);
    }
    expect((await as("pm", "GET", `/projects/${projectId}/files`)).json()).toMatchObject({ files: [] });
    expect((await as("pm", "GET", `/projects/${projectId}/files/${id}/download`)).statusCode).toBe(404);
    for (const response of [await remove(id, 1), await rename(id, "x", 1), await move([id], null, "pm", 1)]) expect(response.statusCode).toBe(404);
  });

  it("moves with the others or not at all", async () => {
    const [here, there] = [await folder(), await folder()];
    const ids = [await file(here.id), await file(), await file(there.id)];
    const moved = await move(ids, there.id);
    expect(moved.json()).toEqual({
      files: ids.map((id, n) => ({ id, folderId: there.id, name: expect.any(String), rowVersion: n === 2 ? 0 : 1 })),
    });
    expect(await lastAudit(ids[0]!)).toMatchObject({ action: "project_file.moved", metadata: { projectId, from: here.id, to: there.id } });
    expect(await lastAudit(ids[2]!)).toBeUndefined();

    const other = await makeRawFile({ projectId: await makeProject({ clientId: null }) });
    const elsewhere = await makeRawFolder({ projectId: (await fileRow(other)).projectId });
    const before = await snapshot("a");
    // One old copy, one unknown, one of another project, a place that is not there.
    expect(outcome(await move(ids, null))).toBe("409 STALE_RESOURCE");
    for (const extra of [randomUUID(), other]) expect((await move([ids[2]!, extra], null)).statusCode).toBe(404);
    for (const place of [randomUUID(), elsewhere.id]) expect((await move([ids[2]!], place)).statusCode).toBe(404);
    for (const list of [[], [ids[2]!, ids[2]!], Array.from({ length: 101 }, () => randomUUID())]) expect((await move(list, null)).statusCode).toBe(400);
    expect(await snapshot("a")).toEqual(before);
    expect((await move([ids[2]!], null)).json()).toMatchObject({ files: [{ folderId: null, rowVersion: 1 }] });
  });

  it("is handed out after authorization: the original, or the light copy to play", async () => {
    const id = await file(null, "clip é.mov");
    const play = () => as("editor", "GET", at(`/files/${id}/playback`));
    const download = await as("editor", "GET", at(`/files/${id}/download`));
    expect(download.json()).toEqual({ id, fileName: "clip é.mov", url: expect.stringContaining(`name=${encodeURIComponent("clip é.mov")}`), expiresInSeconds: 900 });
    expect((await play()).json()).toMatchObject({ id, source: "original", mimeType: "video/quicktime", url: expect.stringMatching(/original$/) });
    await handle.db.insert(projectFileMedia).values({ projectFileId: id, workspaceId: "a", status: "processing", proxyKey: "workspaces/a/derived/proxy.mp4" });
    expect((await play()).json()).toMatchObject({ source: "original" });
    await handle.db.update(projectFileMedia).set({ status: "ready" }).where(eq(projectFileMedia.projectFileId, id));
    expect((await play()).json()).toMatchObject({ source: "preview", mimeType: "video/mp4", url: expect.stringContaining("proxy.mp4") });
    await handle.db.update(projectFileMedia).set({ proxyKey: "workspaces/b/derived/proxy.mp4" }).where(eq(projectFileMedia.projectFileId, id));
    expect((await play()).json()).toMatchObject({ code: "MEDIA_UNAVAILABLE" });
    // Only what a player shows is served to be opened in place.
    const page = await makeRawFile({ projectId, name: "x.html", mimeType: "text/html" });
    expect(outcome(await as("pm", "GET", at(`/files/${page}/playback`)))).toBe("404 MEDIA_UNAVAILABLE");
    expect((await as("pm", "GET", at(`/files/${page}/download`))).statusCode).toBe(200);
    // Nor through a project it is not in.
    expect((await as("pm", "GET", `/projects/project-a/raw/files/${id}/download`)).statusCode).toBe(404);
  });

  it("is signed for a shared window where a browser may keep it, and from the request where it is the original", async () => {
    const id = await file(null, "clip.mov");
    await handle.db.insert(projectFileMedia).values({
      projectFileId: id,
      workspaceId: "a",
      status: "ready",
      posterKey: "workspaces/a/derived/x/p2/poster.jpg",
      proxyKey: "workspaces/a/derived/x/p2/proxy.mp4",
    });
    const sign = vi.spyOn(storage, "presignGetObject");
    try {
      const lifeOf = async (response: Promise<{ statusCode: number }>) => {
        sign.mockClear();
        expect((await response).statusCode).toBe(200);
        return sign.mock.calls.map(([key, life]) => [key.split("/").at(-1), life]);
      };
      const shared = { signingDate: expect.any(Date), expiresIn: 900 };
      expect(await lifeOf(as("pm", "GET", at("")))).toEqual([["poster.jpg", shared]]);
      expect(await lifeOf(as("pm", "GET", at(`/files/${id}/playback`)))).toEqual([["proxy.mp4", shared]]);
      expect(await lifeOf(as("pm", "GET", at(`/files/${id}/download`)))).toEqual([["original", 900]]);
      // Written down when it is given out, so its life starts then.
      expect(await lifeOf(as("pm", "POST", at("/files/download-links"), { fileIds: [id] }))).toEqual([["original", 300]]);
    } finally {
      sign.mockRestore();
    }
  });

  // What an upload of anything but a video is stored as.
  const UNTYPED = "application/octet-stream";
  const playUntyped = async (name: string) => {
    const id = await makeRawFile({ projectId, name, mimeType: UNTYPED });
    return { id, response: await as("editor", "GET", at(`/files/${id}/playback`)) };
  };

  it.each([
    ["still.jpg", "image/jpeg"],
    ["still.jpeg", "image/jpeg"],
    ["STILL.JPG", "image/jpeg"],
    ["still.png", "image/png"],
    ["still.webp", "image/webp"],
    ["loop.gif", "image/gif"],
    ["song.mp3", "audio/mpeg"],
    ["song.wav", "audio/wav"],
    ["song.m4a", "audio/mp4"],
    ["song.ogg", "audio/ogg"],
    ["page.html.png", "image/png"],
  ])("without a stored type, %s is shown in place as %s", async (name, mimeType) => {
    const { id, response } = await playUntyped(name);
    expect(response.statusCode, response.body).toBe(200);
    const { url, ...rest } = response.json() as { url: string };
    expect(rest).toEqual({ id, source: "original", mimeType, expiresInSeconds: 900 });
    const signed = new URL(url).searchParams;
    expect(signed.get("key")).toBe(`workspaces/a/uploads/${id}/original`);
    expect(signed.get("inline")).toBe(mimeType);
    expect(signed.get("name")).toBeNull();
  });

  it.each([
    ...["logo.svg", "page.html", "page.htm", "feed.xml", "code.js", "page.xhtml", "still.png.html", "logo.SVG"],
    ...["still.heic", "still.heif", "still.dng", "still.cr2", "still.cr3", "still.nef", "still.arw", "still.raf", "still.orf", "still.rw2"],
    ...["brief.pdf", "archive.zip", "png", ".png", "still.png.", "constructor", "x.constructor", "x.__proto__"],
  ])("without a stored type, %s is only ever downloaded", async (name) => {
    const { id, response } = await playUntyped(name);
    expect(outcome(response)).toBe("404 MEDIA_UNAVAILABLE");
    expect(response.json()).not.toHaveProperty("url");
    expect((await as("editor", "GET", at(`/files/${id}/download`))).statusCode).toBe(200);
  });

  it("goes by the name only without a stored type, and hides an untyped picture from who may not see it", async () => {
    const page = await makeRawFile({ projectId, name: "page.png", mimeType: "text/html" });
    expect(outcome(await as("pm", "GET", at(`/files/${page}/playback`)))).toBe("404 MEDIA_UNAVAILABLE");
    const picture = await makeRawFile({ projectId, name: "still.png", mimeType: UNTYPED });
    const play = async (who: Who) => (await as(who, "GET", at(`/files/${picture}/playback`))).statusCode;
    expect([await play("tasked"), await play("client")]).toEqual([404, 404]);
    await giveRaw("tasked", projectId, { file: picture });
    expect(await play("tasked")).toBe(200);
  });
});

describe("who may touch a file", () => {
  it("managers all; people of the project what they uploaded; someone with a task only looks; clients nothing", async () => {
    await newProject("client-a");
    await grant(projectId);
    const given = await folder();
    await giveRaw("tasked", projectId, { folder: given.id });
    const [inside, hidden, editors, taskeds] = [await file(given.id), await file(), await file(null, "e.mov", "editor"), await file(given.id, "t.mov", "tasked")];
    const before = await snapshot("a");
    const codes = async (who: Who, id: string) => [
      (await as(who, "GET", at(`/files/${id}/download`))).statusCode,
      (await as(who, "GET", at(`/files/${id}/playback`))).statusCode,
      (await rename(id, "x.mov", 0, who)).statusCode,
      (await move([id], null, who)).statusCode,
      (await remove(id, 0, who)).statusCode,
      (await give([{ kind: "file", id }], { add: [memberOf(who)] }, who)).statusCode,
    ];
    for (const who of ["editor", "writer"] as const) for (const id of [inside, hidden]) expect(await codes(who, id), who).toEqual([200, 200, 403, 403, 403, 403]);
    expect(await codes("writer", editors)).toEqual([200, 200, 403, 403, 403, 403]);
    // Their own upload too: with only a task, an assignment opens and does no more.
    for (const id of [inside, taskeds]) expect(await codes("tasked", id)).toEqual([200, 200, 403, 403, 403, 403]);
    expect(await codes("tasked", hidden)).toEqual([404, 404, 404, 404, 404, 404]);
    for (const id of [inside, hidden, randomUUID()]) expect(await codes("client", id)).toEqual([404, 404, 404, 404, 404, 404]);
    // All or nothing, whoever's the others are.
    expect((await move([editors, hidden], given.id, "editor")).statusCode).toBe(403);
    expect(await snapshot("a")).toEqual(before);
    expect(outcome(await move([editors], given.id, "editor"))).toBe(200);
    expect(outcome(await rename(editors, "mine.mov", 1, "editor"))).toBe(200);
    expect(outcome(await remove(editors, 2, "editor"))).toBe(200);
    expect(outcome(await remove(hidden, 0, "owner"))).toBe(200);
  });
});

describe("assignments", () => {
  it("add and remove people on several items at once, and say who it is now", async () => {
    const day = await folder(undefined, "Day 1");
    const drone = await folder(day, "Drone");
    const clip = await file(day.id);
    const targets: Target[] = [{ kind: "folder", id: drone.id }, { kind: "file", id: clip }];
    await give([{ kind: "folder", id: day.id }], { add: [memberOf("editor")] });
    const response = await give(targets, { add: [memberOf("writer"), memberOf("tasked")] });
    const [tasked, writer] = [
      { memberId: "m-tasked", name: "Person tasked", role: "editor" },
      { memberId: "m-writer", name: "Person writer", role: "scriptwriter" },
    ];
    expect(response.json()).toEqual({ targets: targets.map((target) => ({ ...target, owners: [tasked, writer], othersCount: 0, ownersFrom: null })) });
    const log = await handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, "raw.assigned"), eq(auditLogs.targetId, clip)));
    expect(log.map((row) => [row.targetType, row.actorUserId, row.metadata])).toEqual(
      expect.arrayContaining(["m-tasked", "m-writer"].map((memberId) => ["project_file", userIds.pm, { projectId, memberId }])),
    );
    expect(log).toHaveLength(2);
    const [row] = await handle.db.select().from(rawAssignments).where(eq(rawAssignments.projectFileId, clip));
    expect(row).toMatchObject({ projectId, rawFolderId: null, assignedById: userIds.pm });

    // The last row gone, the folder above decides again.
    const back = await give(targets, { remove: [memberOf("writer"), memberOf("tasked"), "nobody"] });
    expect(back.json()).toMatchObject({
      targets: targets.map(() => ({ owners: [{ memberId: "m-editor" }], ownersFrom: { id: day.id, name: "Day 1" } })),
    });
    expect(await lastAudit(clip)).toMatchObject({ action: "raw.unassigned", metadata: { projectId } });
  });

  it("is the same done twice, and writes nothing the second time", async () => {
    const target: Target = { kind: "folder", id: (await folder()).id };
    expect(outcome(await give([target], { add: ["m-editor"] }))).toBe(200);
    const before = await snapshot("a");
    const logged = await handle.db.$count(auditLogs);
    expect(outcome(await give([target], { add: ["m-editor"], remove: ["m-writer"] }))).toBe(200);
    expect(await snapshot("a")).toEqual(before);
    expect(await handle.db.$count(auditLogs)).toBe(logged);
  });

  it("is no way into a project", async () => {
    const own = await makeProject({ clientId: "client-a" });
    projectId = own;
    await grant(own);
    const target: Target = { kind: "folder", id: (await folder()).id };
    const refused = await give([target], { add: ["m-pm", "m-editor"] });
    expect([outcome(refused), (refused.json() as { message: string }).message]).toEqual(["422 ASSIGNEE_NOT_IN_PROJECT", "Add this person to the project first."]);
    // The same for a client with a grant, someone unknown and someone of another workspace.
    for (const memberId of ["m-client", randomUUID(), "member-b"]) expect(outcome(await give([target], { add: [memberId] }))).toBe("422 ASSIGNEE_NOT_IN_PROJECT");
    expect(await owners(target)).toEqual([]);
    await giveTask("tasked", own);
    expect(outcome(await give([target], { add: ["m-pm", "member-a", "m-tasked"] }))).toBe(200);
    await assign("editor", own);
    expect(outcome(await give([target], { add: ["m-editor"] }))).toBe(200);
    // Someone who has lost it can still be taken off.
    await handle.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.projectId, own));
    expect(outcome(await give([target], { remove: ["m-editor"] }))).toBe(200);
    expect(await owners(target)).toEqual(["m-pm", "m-tasked", "member-a"]);
  });

  it("needs live items of this project, and a sensible list", async () => {
    const mine: Target = { kind: "folder", id: (await folder()).id };
    const own = projectId;
    projectId = await makeProject({ clientId: null });
    const other: Target = { kind: "folder", id: (await folder()).id };
    projectId = own;
    const clip = await file();
    for (const target of [other, { kind: "file", id: mine.id }, { kind: "folder", id: clip }, { kind: "file", id: randomUUID() }] as Target[]) {
      expect((await give([mine, target], { add: ["m-editor"] })).statusCode).toBe(404);
    }
    for (const [targets, change] of [
      [[], { add: ["m-editor"] }],
      [[mine, mine], { add: ["m-editor"] }],
      [[mine], {}],
      [[mine], { add: ["m-editor"], remove: ["m-editor"] }],
    ] as [Target[], object][]) {
      expect((await give(targets, change)).statusCode).toBe(400);
    }
    expect(await owners(mine)).toEqual([]);
  });

  it("keep their rows when the item moves; what was inherited follows the new place", async () => {
    const [asha, ben] = [await folder(), await folder()];
    const [own, plain] = [await file(asha.id, "own.mov"), await file(asha.id, "plain.mov")];
    await give([{ kind: "folder", id: asha.id }], { add: ["m-editor"] });
    await give([{ kind: "folder", id: ben.id }], { add: ["m-writer"] });
    await give([{ kind: "file", id: own }], { add: ["m-pm"] });
    await move([own, plain], ben.id);
    const list = (await as("pm", "GET", at(`?folderId=${ben.id}&sort=name_asc`))).json() as { files: { owners: { memberId: string }[] }[] };
    expect(list.files.map((row) => row.owners.map((o) => o.memberId))).toEqual([["m-pm"], ["m-writer"]]);
  });
});

describe("who may be assigned", () => {
  it("lists those who already see the project, by name and role", async () => {
    const people = async (q = "", who: Who = "pm") => {
      const response = await as(who, "GET", at(`/assignees${q}`));
      expect(response.statusCode, response.body).toBe(200);
      return (response.json() as { assignees: { memberId: string; name: string; role: string }[] }).assignees;
    };
    await grant(projectId);
    const all = await people();
    expect(all.map((row) => row.memberId)).toEqual(["member-a", "m-editor", "m-pm", "m-tasked", "m-writer"].sort((a, b) => nameOf(a).localeCompare(nameOf(b))));
    expect(all.find((row) => row.memberId === "m-writer")).toEqual({ memberId: "m-writer", name: "Person writer", role: "scriptwriter" });
    expect((await people("?q=TASK")).map((row) => row.memberId)).toEqual(["m-tasked"]);
    expect(await people("?q=%25")).toEqual([]);
    // Everyone listed is accepted, and nobody else.
    expect(outcome(await give([{ kind: "file", id: await file() }], { add: all.map((row) => row.memberId) }))).toBe(200);
    await handle.db.update(tasks).set({ assigneeId: null }).where(eq(tasks.projectId, projectId));
    expect((await people()).map((row) => row.memberId)).not.toContain("m-tasked");
  });
  const nameOf = (memberId: string) => (memberId === "member-a" ? "Maya" : `Person ${memberId.slice(2)}`);

  it("is for managers to ask", async () => {
    expect((await as("editor", "GET", at("/assignees"))).statusCode).toBe(403);
    expect((await as("tasked", "GET", at("/assignees"))).statusCode).toBe(403);
  });

  it("tells a client the same of every project, granted or not, there or not", async () => {
    const ask = async (id: string) => {
      const { statusCode, body } = await as("client", "GET", `/projects/${id}/raw/assignees`);
      return { statusCode, body };
    };
    const [ungranted, granted, another] = [projectId, await makeProject({ clientId: "client-a" }), await makeProject({ clientId: null })];
    await grant(granted);
    const unknown = await ask(randomUUID());
    expect(unknown).toMatchObject({ statusCode: 403, body: expect.stringContaining('"FORBIDDEN"') });
    for (const id of [ungranted, granted, another, "project-b"]) expect(await ask(id), id).toEqual(unknown);
  });
});

describe("a read-only workspace", () => {
  it("still shows and hands out raw footage, and changes none of it", async () => {
    const [box, other] = [await folder(), await folder()];
    const id = await file(box.id);
    const setStatus = (status: "active" | "read_only") => handle.db.update(workspaces).set({ status }).where(eq(workspaces.id, "a"));
    await setStatus("read_only");
    try {
      const before = await snapshot("a");
      for (const url of [at(""), at(`?folderId=${box.id}`), at(`/files/${id}/download`), at(`/files/${id}/playback`)]) {
        expect((await as("pm", "GET", url)).statusCode, url).toBe(200);
      }
      const list = (await as("pm", "GET", at(`?folderId=${box.id}`))).json() as { files: { _perm: { actions: string[] } }[] };
      expect(list.files.map((row) => [...row._perm.actions].sort())).toEqual([["download", "view"]]);
      const writes: [string, () => ReturnType<typeof as>][] = [
        ["create a folder at the root", () => as("pm", "POST", at("/folders"), { name: "New" })],
        ["create a folder in another", () => as("pm", "POST", at("/folders"), { parentId: box.id, name: "New" })],
        ...[undefined, box.id].map((rawFolderId): [string, () => ReturnType<typeof as>] => [
          rawFolderId ? "upload into a folder" : "upload",
          () => as("pm", "POST", "/uploads", { intent: "project_file", projectId, fileName: "a.mov", size: 1, projectFileKind: "raw", rawFolderId }),
        ]),
        ["rename a folder", () => as("pm", "PATCH", at(`/folders/${box.id}`), { name: "x", expectedRowVersion: 0 })],
        ["rename a file", () => rename(id, "x.mov")],
        ["move a folder", () => as("pm", "POST", at(`/folders/${box.id}/move`), { parentId: other.id, expectedRowVersion: 0 })],
        ["move a file", () => move([id], null)],
        ["delete a folder", () => removeFolder(box.id)],
        ["delete a file", () => remove(id)],
        ["assign", () => give([{ kind: "file", id }], { add: ["m-editor"] })],
        ["take off", () => give([{ kind: "folder", id: box.id }], { remove: ["m-editor"] })],
      ];
      for (const [name, write] of writes) {
        const response = await write();
        expect([response.statusCode, response.json()], name).toMatchObject([403, { reason: "read_only" }]);
      }
      expect(await snapshot("a")).toEqual(before);
    } finally {
      await setStatus("active");
    }
  });
});

describe("the members of a project", () => {
  it("show an address only to whoever may see the team", async () => {
    const members = async (who: Who) => (await as(who, "GET", `/projects/${projectId}/members`)).json() as { members: Record<string, unknown>[] };
    const [managers, editors] = [await members("pm"), await members("editor")];
    expect(managers.members.every((row) => typeof row.email === "string")).toBe(true);
    expect((await members("owner")).members).toEqual(managers.members);
    expect(emailKeys(editors)).toEqual([]);
    // Nothing else of the answer changes.
    expect(editors.members.map((row, n) => ({ ...row, email: managers.members[n]!.email }))).toEqual(managers.members);
    expect(emailKeys(await members("writer"))).toEqual([]);
  });
});

describe("races (§10)", () => {
  const fresh = async <T extends object>(make: () => Promise<T>) => ({ projectId: await newProject(), ...(await make()) });
  const theFile = ({ it }: { it: string }) => ({ table: "project_files", id: it }) as const;

  it("move a file × delete the folder it is in: out in time, or deleted with it", async () => {
    const [first, second] = await bothOrders(
      () => fresh(async () => { const box = await folder(); return { box, it: await file(box.id) }; }),
      ({ it }) => move([it], null),
      ({ box }) => removeFolder(box.id),
    );
    expect([first.a, first.b]).toEqual([200, 200]);
    expect(await fileRow(first.fixture.it)).toMatchObject({ rawFolderId: null, deletedAt: null });
    expect([second.a, second.b]).toEqual(["404 NOT_FOUND", 200]);
    expect((await fileRow(second.fixture.it)).deletionId).toBe((await folderRow(second.fixture.box.id)).deletionId);
  });

  it("move a file × delete the folder it goes to: deleted with it, or it stays", async () => {
    const [first, second] = await bothOrders(
      () => fresh(async () => ({ box: await folder(), it: await file() })),
      ({ box, it }) => move([it], box.id),
      ({ box }) => removeFolder(box.id),
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([200, 200, "404 NOT_FOUND", 200]);
    expect((await fileRow(first.fixture.it)).deletedAt).not.toBeNull();
    expect(await fileRow(second.fixture.it)).toMatchObject({ rawFolderId: null, deletedAt: null });
  });

  it("delete a file × delete its folder: each in its own deletion, or with the folder", async () => {
    const [first, second] = await bothOrders(
      () => fresh(async () => { const box = await folder(); return { box, it: await file(box.id) }; }),
      ({ it }) => remove(it),
      ({ box }) => removeFolder(box.id),
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([200, 200, "404 NOT_FOUND", 200]);
    const deletions = async ({ box, it }: { box: { id: string }; it: string }) => [(await fileRow(it)).deletionId, (await folderRow(box.id)).deletionId];
    const [apart, together] = [await deletions(first.fixture), await deletions(second.fixture)];
    expect(apart[0]).not.toBe(apart[1]);
    expect(together[0]).toBe(together[1]);
    // On its own it lets go of the folder; with it, it stays inside for a restore.
    expect(await fileRow(first.fixture.it)).toMatchObject({ rawFolderId: null, deletedFromId: first.fixture.box.id });
    expect((await fileRow(second.fixture.it)).rawFolderId).toBe(second.fixture.box.id);
  });

  it("move × move, and rename × delete, of one file: the second is told", async () => {
    const moves = await bothOrders(
      () => fresh(async () => ({ x: await folder(), y: await folder(), it: await file() })),
      ({ it, x }) => move([it], x.id),
      ({ it, y }) => move([it], y.id),
      theFile,
    );
    expect(moves.map(({ a, b }) => [a, b])).toEqual([[200, "409 STALE_RESOURCE"], ["409 STALE_RESOURCE", 200]]);
    const [first, second] = await bothOrders(
      () => fresh(async () => ({ it: await file() })),
      ({ it }) => rename(it, "new.mov"),
      ({ it }) => remove(it),
      theFile,
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([200, "409 STALE_RESOURCE", "404 NOT_FOUND", 200]);
  });

  it("rename a file × delete its folder: both, and the file is deleted", async () => {
    // The rename holds only the file, so they wait on that.
    const [first, second] = await bothOrders(
      () => fresh(async () => { const box = await folder(); return { box, it: await file(box.id) }; }),
      ({ it }) => rename(it, "new.mov"),
      ({ box }) => removeFolder(box.id),
      theFile,
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([200, 200, "404 NOT_FOUND", 200]);
    for (const { fixture } of [first, second]) expect((await fileRow(fixture.it)).deletedAt).not.toBeNull();
    expect((await fileRow(first.fixture.it)).name).toBe("new.mov");
  });

  it("assign × remove the member: no row for someone who is gone", async () => {
    let n = 0;
    const [first, second] = await bothOrders(
      () =>
        fresh(async () => {
          const memberId = `m-leaver-${++n}`;
          const { userId } = await inviteUser({ email: `leaver${n}@starship.test`, name: "Leaver", headers: { origin: "http://localhost:3000" } });
          await handle.db.insert(workspaceMembers).values({ id: memberId, workspaceId: "a", userId, role: "editor" });
          await handle.db.insert(projectMemberAssignments).values({ id: randomUUID(), workspaceId: "a", projectId, memberId });
          return { memberId, target: { kind: "folder", id: (await folder()).id } as Target };
        }),
      ({ target, memberId }) => give([target], { add: [memberId] }),
      ({ memberId }) => as("owner", "DELETE", `/members/${memberId}`),
      ({ memberId }) => ({ table: "workspace_members", id: memberId }),
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([200, 200, "422 ASSIGNEE_NOT_IN_PROJECT", 200]);
    for (const { fixture } of [first, second]) expect(await owners(fixture.target)).toEqual([]);
    await handle.db.delete(users).where(eq(users.name, "Leaver"));
  });

  it("assign × take the project away: refused, or a row that opens nothing", async () => {
    const [first, second] = await bothOrders(
      () => fresh(async () => ({ target: { kind: "folder", id: (await folder()).id } as Target })),
      ({ target }) => give([target], { add: ["m-writer"] }),
      ({ projectId: id }) => as("pm", "PUT", `/projects/${id}/member-assignments`, { memberId: "m-writer", assigned: false }),
      () => ({ table: "workspace_members", id: "m-writer" }),
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([200, 200, "422 ASSIGNEE_NOT_IN_PROJECT", 200]);
    expect([await owners(first.fixture.target), await owners(second.fixture.target)]).toEqual([["m-writer"], []]);
    expect((await as("writer", "GET", `/projects/${first.fixture.projectId}/raw`)).statusCode).toBe(404);
  });

  it("assign × delete the item: 404, or a row on something deleted", async () => {
    for (const kind of ["folder", "file"] as const) {
      const [first, second] = await bothOrders(
        () => fresh(async () => ({ it: kind === "folder" ? (await folder()).id : await file() })),
        ({ it }) => give([{ kind, id: it }], { add: ["m-editor"] }),
        ({ it }) => (kind === "folder" ? removeFolder(it) : remove(it)),
        kind === "file" ? theFile : undefined,
      );
      expect([first.a, first.b, second.a, second.b], kind).toEqual([200, 200, "404 NOT_FOUND", 200]);
      expect(await owners({ kind, id: second.fixture.it })).toEqual([]);
    }
  });

  it("assign twice at once: one row, both 200", async () => {
    const both = await bothOrders(
      () => fresh(async () => ({ it: await file() })),
      ({ it }) => give([{ kind: "file", id: it }], { add: ["m-editor"] }),
      ({ it }) => give([{ kind: "file", id: it }], { add: ["m-editor"] }, "owner"),
    );
    for (const { a, b, fixture } of both) {
      expect([a, b]).toEqual([200, 200]);
      expect(await owners({ kind: "file", id: fixture.it })).toEqual(["m-editor"]);
    }
  });

  it("two people swapped in opposite ways at once: no deadlock", async () => {
    await fresh(async () => ({}));
    const targets: Target[] = [];
    for (let n = 0; n < 12; n++) targets.push({ kind: "file", id: await file() });
    await give(targets, { add: ["m-editor"] });
    for (let n = 0; n < 8; n++) {
      const answers = await Promise.all([
        give(targets, { add: ["m-writer"], remove: ["m-editor"] }),
        give([...targets].reverse(), { add: ["m-editor"], remove: ["m-writer"] }),
        give(targets, { add: ["m-writer"], remove: ["m-editor"] }, "owner"),
      ]);
      expect(answers.map(outcome)).toEqual([200, 200, 200]);
      const now = await Promise.all(targets.map(owners));
      expect(new Set(now.map(String)).size).toBe(1);
    }
  });

  it("lose the project × open an assigned file: 404 from the commit on", async () => {
    const it = await file();
    await giveRaw("tasked", projectId, { file: it });
    const open = async () => (await as("tasked", "GET", at(`/files/${it}/download`))).statusCode;
    const other = await handle.pool.connect();
    try {
      await other.query("BEGIN");
      await other.query("UPDATE tasks SET assignee_id = NULL WHERE project_id = $1", [projectId]);
      expect(await open()).toBe(200);
      await other.query("COMMIT");
      expect(await open()).toBe(404);
    } finally {
      await other.query("ROLLBACK");
      other.release();
    }
  });

  it("leave every tree sound", () => expectSoundRaw(projectId));
});
