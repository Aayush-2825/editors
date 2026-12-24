/**
 * RD1, the links: a batch of downloads in one request. Every file is judged on its
 * own by the rules of Tree B (FOLDERS-V2-AND-HIERARCHY-PLAN §9); a link is a
 * credential, short-lived, and written down nowhere.
 */
import { randomUUID } from "node:crypto";
import { and, auditLogs, eq, idempotencyKeys, projectFileMedia, projectFiles, projects, tasks, workspaceMembers } from "@repo/db/testing";
import { contentDisposition } from "@repo/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { app, FILE_B, handle, stopHarness } from "../test/fixtures.js";
import { assign, giveRaw, giveTask, makeProject, makeRawFile, memberOf, userIds, type Who } from "../test/hierarchy-harness.js";
import { interrupt, queriesOf } from "../test/queries.js";
import { file, folder, lines, links, linksOf, otherProjectId, projectId, startFilm, whileLocked } from "../test/raw-downloads.js";

beforeAll(startFilm, 120_000);
afterAll(stopHarness);

const audits = (id: string) => handle.db.select().from(auditLogs).where(and(eq(auditLogs.targetId, id), eq(auditLogs.action, "project_file.download_authorized")));

describe("the links", () => {
  const signed = (id: string, fileName: string) => ({ id, fileName, url: expect.stringContaining(`/workspaces/a/uploads/${id}/original?`) });
  const denied = (id: string) => ({ id, denied: "not_found" });

  it.each(["pm", "editor", "writer", "tasked"] as const)("judges every file on its own: %s", async (who) => {
    const unknown = randomUUID();
    const seesAll = who !== "tasked";
    const response = await links(who, [file.root, file.day, file.hidden, file.drone, file.gone, file.given, file.inGone, file.card, file.elsewhere, FILE_B, unknown]);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      expiresInSeconds: 300,
      files: [
        seesAll ? signed(file.root, "root.mov") : denied(file.root),
        signed(file.day, "day.mov"),
        seesAll ? signed(file.hidden, "hidden.mov") : denied(file.hidden),
        signed(file.drone, "drone.mov"),
        denied(file.gone),
        signed(file.given, "given.mov"),
        denied(file.inGone),
        signed(file.card, "card.mov"),
        denied(file.elsewhere),
        denied(FILE_B),
        denied(unknown),
      ],
    });
    expect(response.body).not.toMatch(/gone\.mov|elsewhere|brief/);
    if (!seesAll) expect(response.body).not.toMatch(/root\.mov|hidden\.mov/);
  });

  it("gives no link to a file that was deleted or moved to another project after it was judged", async () => {
    const own = await makeProject({ clientId: null });
    for (const change of [{ deletedAt: new Date(), purgeAfter: new Date() }, { projectId: otherProjectId }]) {
      const id = await makeRawFile({ projectId: own });
      const response = await interrupt(
        /"object_key".* from "project_files"/s,
        () => handle.db.update(projectFiles).set(change).where(eq(projectFiles.id, id)),
        () => links("pm", [id], own),
      );
      expect(response.json()).toEqual({ expiresInSeconds: 300, files: [denied(id)] });
    }
  });

  it("signs the original as an attachment under a clean name, for 300 seconds", async () => {
    const own = await makeProject({ clientId: null });
    const names = ['a"; filename=evil.html', "../b/c\r\nSet-Cookie: x.mov", "...", "\u{1F600} é.mov"];
    const ids: string[] = [];
    for (const name of names) ids.push(await makeRawFile({ projectId: own, name }));
    await handle.db.insert(projectFileMedia).values({ projectFileId: ids[0]!, workspaceId: "a", status: "ready", proxyKey: "workspaces/a/derived/proxy.mp4", posterKey: "workspaces/a/derived/poster.jpg" });
    const { files } = await linksOf("pm", ids, own);
    for (const [n, item] of files.entries()) {
      if (!("url" in item)) throw new Error("no link");
      const url = new URL(item.url);
      expect(url.pathname).toBe(`/codec/workspaces/a/uploads/${ids[n]}/original`);
      expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
      expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
      const disposition = url.searchParams.get("response-content-disposition");
      expect(disposition).toBe(contentDisposition(names[n]!));
      expect(disposition).toMatch(/^attachment; filename="[^"\r\n]+"; filename\*=UTF-8''[^\s;"]+$/);
      expect(item.fileName).not.toMatch(/[/\\\r\n]/);
    }
  });

  it("never signs a key that leaves the workspace", async () => {
    const own = await makeProject({ clientId: null });
    const [good, foreign] = [await makeRawFile({ projectId: own, name: "good.mov" }), await makeRawFile({ projectId: own, name: "foreign.mov" })];
    await handle.db.update(projectFiles).set({ objectKey: "workspaces/b/uploads/x/original" }).where(eq(projectFiles.id, foreign));
    expect((await links("pm", [foreign, good], own)).json()).toEqual({ expiresInSeconds: 300, files: [{ id: foreign, denied: "unavailable" }, signed(good, "good.mov")] });
  });

  it("takes 1 to 200 different files", async () => {
    const ids = Array.from({ length: 200 }, () => randomUUID());
    expect((await links("pm", ids)).statusCode).toBe(200);
    for (const bad of [[...ids, randomUUID()], [], [file.day, file.day]]) {
      const response = await links("pm", bad);
      expect([response.statusCode, response.json()]).toMatchObject([400, { code: "VALIDATION_ERROR" }]);
    }
  });

  it("writes one audit row for a batch, with how many and no names, and stores no link", async () => {
    const own = await makeProject({ clientId: null });
    const ids = [await makeRawFile({ projectId: own, name: "Zirconium one.mov" }), await makeRawFile({ projectId: own, name: "Zirconium two.mov" })];
    const before = await handle.db.select().from(idempotencyKeys);
    await links("pm", [...ids, randomUUID()], own);
    const rows = await audits(own);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspaceId: "a", actorUserId: userIds.pm, targetType: "project", metadata: { projectId: own, count: 2 } });
    expect(Object.keys(rows[0]!.metadata as object).sort()).toEqual(["count", "projectId"]);
    expect(JSON.stringify(rows)).not.toMatch(/Zirconium|https?:|X-Amz|original/);
    expect(await handle.db.select().from(idempotencyKeys)).toHaveLength(before.length);
    // A batch with nothing in it for the caller is written down too.
    await links("pm", [randomUUID()], own);
    expect((await audits(own)).map((row) => (row.metadata as { count: number }).count).sort()).toEqual([0, 2]);
  });

  it("puts no link, signature or storage key in the log", async () => {
    const consoles = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    lines.length = 0;
    const { files } = await linksOf("pm", [file.day, file.root, randomUUID()]);
    const said = lines.join("") + JSON.stringify(consoles.flatMap((spy) => spy.mock.calls));
    for (const spy of consoles) spy.mockRestore();
    expect(said).toContain("/raw/files/download-links");
    const urls = files.flatMap((item) => ("url" in item ? [item.url] : []));
    expect(urls).toHaveLength(2);
    for (const url of urls) for (const secret of [url, new URL(url).searchParams.get("X-Amz-Signature")!, new URL(url).pathname]) expect(said).not.toContain(secret);
    expect(said).not.toMatch(/X-Amz-|\/original/);
  });

  it("allows one person 30 batches a minute, whatever the project, and leaves others alone", async () => {
    // The only batches of the owner in this file.
    for (let n = 0; n < 30; n++) expect((await links("owner", [file.day], n % 2 ? projectId : otherProjectId)).statusCode).toBe(200);
    const before = (await audits(projectId)).length;
    const over = await links("owner", [file.day]);
    expect([over.statusCode, over.json()]).toMatchObject([429, { code: "RATE_LIMITED" }]);
    expect(Number(over.headers["retry-after"])).toBeGreaterThan(0);
    expect(over.body).not.toContain("X-Amz");
    expect(await audits(projectId)).toHaveLength(before);
    expect((await links("editor", [file.day])).statusCode).toBe(200);
  });
});

describe("who may ask at all", () => {
  it("a client gets the same 404 for every project, and leaves no audit row", async () => {
    // Even if a row ever named one.
    await giveRaw("client", projectId, { folder: folder.day.id });
    const before = (await audits(projectId)).length;
    const unknown = await links("client", [file.day], randomUUID());
    expect([unknown.statusCode, unknown.json()]).toMatchObject([404, { code: "NOT_FOUND" }]);
    for (const answer of [await links("client", [file.day]), await links("client", [file.elsewhere], otherProjectId)]) {
      expect([answer.statusCode, answer.body]).toEqual([404, unknown.body]);
    }
    expect(await audits(projectId)).toHaveLength(before);
  });

  it("nobody without a session, a guest's included", async () => {
    const headers = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a", cookie: "cs_guest_link-a=anything" };
    const url = `/api/v1/workspace/projects/${projectId}/raw/files/download-links`;
    expect((await app.inject({ method: "POST", url, headers, payload: { fileIds: [file.day] } })).statusCode).toBe(401);
  });

  it("an editor is not told that another project is there", async () => {
    const unknown = await links("editor", [file.elsewhere], randomUUID());
    const other = await links("editor", [file.elsewhere], otherProjectId);
    expect([other.statusCode, other.body]).toEqual([404, unknown.body]);
  });

  it("works in a workspace that is locked over a bill", () =>
    whileLocked(async () => {
      for (const who of ["pm", "tasked"] as const) {
        expect((await linksOf(who, [file.day])).files).toEqual([{ id: file.day, fileName: "day.mov", url: expect.stringContaining("X-Amz-Signature=") }]);
      }
    }));

  it("ends with the assignment, the task, the membership, and the project", async () => {
    const own = await makeProject({ clientId: null });
    await assign("writer", own);
    await giveTask("tasked", own);
    const id = await makeRawFile({ projectId: own, name: "own.mov" });
    const got = async (who: Who) => {
      const response = await links(who, [id], own);
      return response.statusCode === 200 ? "url" in (response.json() as { files: object[] }).files[0]! : response.statusCode;
    };
    expect([await got("tasked"), await got("writer"), await got("pm")]).toEqual([false, true, true]);
    await giveRaw("tasked", own, { file: id });
    expect(await got("tasked")).toBe(true);
    await handle.db.update(tasks).set({ assigneeId: null }).where(eq(tasks.projectId, own));
    expect(await got("tasked")).toBe(404);
    await handle.db.delete(workspaceMembers).where(eq(workspaceMembers.id, memberOf("writer")));
    expect(await got("writer")).toBe(403);
    await handle.db.update(projects).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(projects.id, own));
    expect(await got("pm")).toBe(404);
  });
});

it("a batch costs the same for 1 file and for 50", async () => {
  const own = await makeProject({ clientId: null });
  await giveTask("tasked", own);
  const ids: string[] = [];
  const add = async (n: number) => {
    for (let i = 0; i < n; i++) {
      const id = await makeRawFile({ projectId: own });
      await giveRaw("tasked", own, { file: id });
      ids.push(id);
    }
  };
  const cost = async () => {
    const counts: number[] = [];
    for (const who of ["pm", "tasked"] as const) counts.push(await queriesOf(() => links(who, ids, own)));
    return counts;
  };
  await add(1);
  const one = await cost();
  await add(49);
  expect((await linksOf("tasked", ids, own)).files.filter((item) => "url" in item)).toHaveLength(50);
  expect(await cost()).toEqual(one);
  for (const count of one) expect(count).toBeGreaterThan(3);
}, 30_000);
