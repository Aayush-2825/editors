/**
 * RD1, the manifest: every file below a raw folder, with its path, for someone who
 * may download each of them (FOLDERS-V2-AND-HIERARCHY-PLAN §9).
 */
import { randomUUID } from "node:crypto";
import { and, eq, projectFiles, projects, tasks, workspaceMembers } from "@repo/db/testing";
import type { RawManifestFile } from "@repo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, RAW_FOLDER_B, stopHarness } from "../test/fixtures.js";
import { assign, giveRaw, giveTask, makeProject, makeRawFile, makeRawFolder, memberOf, userIds, type Who } from "../test/hierarchy-harness.js";
import { queriesOf } from "../test/queries.js";
import { file, folder, manifest, manifestOf, otherProjectId, projectId, startFilm, walk, whileLocked } from "../test/raw-downloads.js";

beforeAll(startFilm, 120_000);
afterAll(stopHarness);

const paths = (entries: RawManifestFile[]) => entries.map((entry) => entry.path).sort();
const ALL = ["Day 1/Drone/drone.mov", "Day 1/day.mov", "Secret/Cards/card.mov", "Secret/given.mov", "Secret/hidden.mov", "root.mov"];

describe("the manifest", () => {
  it.each(["owner", "pm", "editor", "writer"] as const)("lists everything below the project or a folder, once: %s", async (who) => {
    const all = await walk(who);
    expect(paths(all)).toEqual(ALL);
    expect(all.find((entry) => entry.path === "Day 1/Drone/drone.mov")).toEqual({ id: file.drone, path: "Day 1/Drone/drone.mov", sizeBytes: 7 });
    expect(paths(await walk(who, `folderId=${folder.day.id}`))).toEqual(["Drone/drone.mov", "day.mov"]);
    expect(paths(await walk(who, `folderId=${folder.drone.id}`))).toEqual(["drone.mov"]);
  });

  it("starts at what was assigned to someone with only a task, and names nothing above it", async () => {
    expect(paths(await walk("tasked"))).toEqual(["Cards/card.mov", "Day 1/Drone/drone.mov", "Day 1/day.mov", "given.mov"]);
    expect(paths(await walk("tasked", `folderId=${folder.day.id}`))).toEqual(["Drone/drone.mov", "day.mov"]);
    expect(paths(await walk("tasked", `folderId=${folder.cards.id}`))).toEqual(["card.mov"]);
    expect((await manifest("tasked")).body).not.toMatch(/Secret|hidden|root\.mov/);
  });

  it("gives one answer for a folder that is hidden, deleted, elsewhere or unknown", async () => {
    const unknown = await manifest("tasked", `folderId=${randomUUID()}`);
    expect([unknown.statusCode, unknown.json()]).toMatchObject([404, { code: "NOT_FOUND" }]);
    for (const id of [folder.secret.id, folder.gone.id, RAW_FOLDER_B]) expect((await manifest("tasked", `folderId=${id}`)).body).toBe(unknown.body);
    for (const id of [folder.gone.id, RAW_FOLDER_B]) expect((await manifest("owner", `folderId=${id}`)).body).toBe(unknown.body);
    const crossed = await manifest("owner", `folderId=${folder.day.id}`, otherProjectId);
    expect([crossed.statusCode, crossed.body]).toEqual([404, unknown.body]);
    expect((await manifest("editor", "", otherProjectId)).statusCode).toBe(404);
  });

  it("passes over a deleted file between two others, and still fills the page", async () => {
    const own = await makeProject({ clientId: null });
    for (const name of ["1.mov", "2.mov", "3.mov"]) await makeRawFile({ projectId: own, name });
    await handle.db.update(projectFiles).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(and(eq(projectFiles.projectId, own), eq(projectFiles.name, "2.mov")));
    const { files, nextCursor } = await manifestOf("pm", "limit=2", own);
    expect([files.map((entry) => entry.path), nextCursor]).toEqual([["1.mov", "3.mov"], null]);
  });

  it("neither skips nor repeats a file when others are renamed and moved between two pages", async () => {
    const own = await makeProject({ clientId: null });
    const [from, to] = [await makeRawFolder({ projectId: own, name: "From" }), await makeRawFolder({ projectId: own, name: "To" })];
    const ids: string[] = [];
    // Three to an instant, so that pages end inside a tie.
    for (let n = 0; n < 9; n++) ids.push(await makeRawFile({ projectId: own, folderId: from.id, name: `${n}.mov`, createdAt: new Date(Date.UTC(2026, 0, 1 + Math.floor(n / 3))) }));
    const first = await manifestOf("pm", "limit=4", own);
    await handle.db.update(projectFiles).set({ name: "zzz.mov", rawFolderId: to.id }).where(eq(projectFiles.id, first.files[0]!.id));
    await handle.db.update(projectFiles).set({ name: "000.mov", rawFolderId: to.id }).where(eq(projectFiles.id, ids[8]!));
    const second = await manifestOf("pm", `limit=100&cursor=${first.nextCursor}`, own);
    const seen = [...first.files, ...second.files];
    expect(seen.map((entry) => entry.id).sort()).toEqual([...ids].sort());
    expect(seen.find((entry) => entry.id === ids[8])!.path).toBe("To/000.mov");
  });

  it("makes every part of a path one safe name", async () => {
    const own = await makeProject({ clientId: null });
    const up = await makeRawFolder({ projectId: own, name: ".." });
    const slashed = await makeRawFolder({ projectId: own, parent: up, name: "a/../b\\c" });
    await makeRawFile({ projectId: own, folderId: slashed.id, name: "../x\u0007.mov" });
    expect(paths(await walk("pm", "", 10, own))).toEqual(["file/a-..-b-c/-x.mov"]);
  });

  it("gives at most 500 files, asked or not, and refuses to be asked for more", async () => {
    const own = await makeProject({ clientId: null });
    await handle.pool.query(
      `insert into project_files (id, workspace_id, project_id, name, kind, mime_type, size_bytes, object_key, uploaded_by)
       select gen_random_uuid()::text, 'a', $1, 'clip ' || n, 'raw', 'video/mp4', 1, 'workspaces/a/k', $2 from generate_series(1, 501) n`,
      [own, userIds.pm],
    );
    for (const query of ["", "limit=500"]) {
      const page = await manifestOf("pm", query, own);
      expect([page.files.length, page.nextCursor === null]).toEqual([500, false]);
    }
    expect((await manifest("pm", "limit=501", own)).statusCode).toBe(400);
    expect(new Set((await walk("pm", "", 500, own)).map((entry) => entry.id)).size).toBe(501);
  });

  it("refuses a cursor of another folder", async () => {
    const { nextCursor } = await manifestOf("pm", "limit=1");
    const crossed = await manifest("pm", `limit=1&folderId=${folder.day.id}&cursor=${nextCursor}`);
    expect([crossed.statusCode, crossed.json()]).toMatchObject([400, { code: "INVALID_CURSOR" }]);
  });
});

describe("who may ask at all", () => {
  it("a client gets the same 404 for every project and folder", async () => {
    // Even if a row ever named one.
    await giveRaw("client", projectId, { folder: folder.day.id });
    const unknown = await manifest("client", "", randomUUID());
    expect([unknown.statusCode, unknown.json()]).toMatchObject([404, { code: "NOT_FOUND" }]);
    for (const answer of [await manifest("client"), await manifest("client", `folderId=${folder.day.id}`), await manifest("client", "", otherProjectId)]) {
      expect([answer.statusCode, answer.body]).toEqual([404, unknown.body]);
    }
  });

  it("nobody without a session, a guest's included", async () => {
    const headers = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a", cookie: "cs_guest_link-a=anything" };
    expect((await app.inject({ method: "GET", url: `/api/v1/workspace/projects/${projectId}/raw/manifest`, headers })).statusCode).toBe(401);
  });

  it("an editor is not told that another project is there", async () => {
    const unknown = await manifest("editor", "", randomUUID());
    const other = await manifest("editor", "", otherProjectId);
    expect([other.statusCode, other.body]).toEqual([404, unknown.body]);
  });

  it("works in a workspace that is locked over a bill", () =>
    whileLocked(async () => {
      expect(paths((await manifestOf("tasked", `folderId=${folder.day.id}`)).files)).toEqual(["Drone/drone.mov", "day.mov"]);
    }));

  it("ends with the task, with the membership, and with the project", async () => {
    const own = await makeProject({ clientId: null });
    await assign("writer", own);
    await giveTask("tasked", own);
    await giveRaw("tasked", own, { file: await makeRawFile({ projectId: own }) });
    const status = async (who: Who) => (await manifest(who, "", own)).statusCode;
    expect([await status("tasked"), await status("writer"), await status("pm")]).toEqual([200, 200, 200]);
    await handle.db.update(tasks).set({ assigneeId: null }).where(eq(tasks.projectId, own));
    expect(await status("tasked")).toBe(404);
    await handle.db.delete(workspaceMembers).where(eq(workspaceMembers.id, memberOf("writer")));
    expect(await status("writer")).toBe(403);
    await handle.db.update(projects).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(projects.id, own));
    expect(await status("pm")).toBe(404);
  });
});

it("a page costs the same for 1 file and for 50", async () => {
  const own = await makeProject({ clientId: null });
  await giveTask("tasked", own);
  const top = await makeRawFolder({ projectId: own });
  await giveRaw("tasked", own, { folder: top.id });
  const add = async (n: number) => {
    for (let i = 0; i < n; i++) await makeRawFile({ projectId: own, folderId: (await makeRawFolder({ projectId: own, parent: top })).id });
  };
  const cost = async () => {
    const counts: number[] = [];
    for (const who of ["pm", "tasked"] as const) counts.push(await queriesOf(() => manifest(who, `folderId=${top.id}`, own)));
    return counts;
  };
  await add(1);
  const one = await cost();
  await add(49);
  expect((await manifestOf("tasked", "", own)).files).toHaveLength(50);
  expect(await cost()).toEqual(one);
  for (const count of one) expect(count).toBeGreaterThan(3);
}, 30_000);
