/** Scripts (SCRIPTS-V2-PLAN §3, §5.2, §8): who sees which, versions, restore, sharing by name, archive and delete. */
import { randomUUID } from "node:crypto";
import {
  and,
  auditLogs,
  comments,
  eq,
  projectMemberAssignments,
  projects,
  reviewRequests,
  scriptComments,
  scriptMembers,
  scripts,
  scriptVersions,
  users,
  workspaces,
} from "@repo/db/testing";
import { scriptBlockText, type ScriptBlock, type ScriptSnapshot } from "@repo/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "./lib/errors.js";
import type { LiveScripts } from "./lib/live-scripts.js";
import { analyzeTestDatabase, handle, stopHarness } from "../test/fixtures.js";
import { as, memberOf, startHierarchyHarnessWith, userIds, WHO, type Who } from "../test/hierarchy-harness.js";
import { queriesOf } from "../test/queries.js";

const block = (id: string, text: string, type = "paragraph"): ScriptBlock => ({ id, type, props: {}, content: [{ type: "text", text, styles: {} }], children: [] });
const snapshotOf = (...blocks: ScriptBlock[]): ScriptSnapshot => ({
  yjsState: Buffer.from("live").toString("base64"),
  plainText: blocks.map((each) => scriptBlockText(each)).join("\n"),
  content: blocks,
});
/** Stands in for the live server: `script-live.ts` in `apps/realtime` has the real one's tests. */
const live = {
  read: vi.fn<LiveScripts["read"]>(),
  restore: vi.fn<LiveScripts["restore"]>(),
  accessChanged: vi.fn<LiveScripts["accessChanged"]>(),
};

beforeAll(async () => {
  await startHierarchyHarnessWith(undefined, { liveScripts: live });
  await handle.db.insert(projects).values([
    { id: "p-in", workspaceId: "a", name: "Staffed", clientId: "client-a" },
    { id: "p-out", workspaceId: "a", name: "Elsewhere", clientId: "client-a" },
  ]);
  await handle.db.insert(projectMemberAssignments).values(
    (["editor", "writer"] as const).map((who) => ({ id: randomUUID(), workspaceId: "a", projectId: "p-in", memberId: memberOf(who) })),
  );
}, 120_000);
beforeEach(() => {
  live.read.mockReset().mockResolvedValue(snapshotOf(block("b1", "As everyone has it")));
  live.restore.mockReset().mockResolvedValue();
  live.accessChanged.mockReset().mockResolvedValue();
});
afterAll(stopHarness);

const makeScript = async (values: Partial<typeof scripts.$inferInsert> = {}, sharedWith: Who[] = []) => {
  const id = randomUUID();
  await handle.db.insert(scripts).values({ id, workspaceId: "a", title: "Pilot", ...values });
  if (sharedWith.length > 0) {
    await handle.db.insert(scriptMembers).values(sharedWith.map((who) => ({ workspaceId: "a", scriptId: id, userId: userIds[who] })));
  }
  return id;
};
const rowOf = async (id: string) => (await handle.db.select().from(scripts).where(eq(scripts.id, id)))[0]!;
const versionsOf = (id: string) => handle.db.select().from(scriptVersions).where(eq(scriptVersions.scriptId, id)).orderBy(scriptVersions.versionNumber);
const auditOf = async (id: string) =>
  (await handle.db.select().from(auditLogs).where(and(eq(auditLogs.targetType, "script"), eq(auditLogs.targetId, id))).orderBy(auditLogs.createdAt)).map(({ action, actorUserId, metadata }) => ({ action, actorUserId, metadata }));
/** The script was once sent for review. */
const makeReviewed = async (values: Partial<typeof scripts.$inferInsert> = {}) => {
  const id = await makeScript({ projectId: "p-in", createdByUserId: userIds.writer, ...values });
  const versionId = randomUUID();
  await handle.db.insert(scriptVersions).values({ id: versionId, workspaceId: "a", scriptId: id, versionNumber: 1, title: "Pilot", label: "v1", content: [] });
  await handle.db.insert(reviewRequests).values({
    id: randomUUID(), workspaceId: "a", projectId: "p-in", subjectKind: "script_version", scriptId: id, scriptVersionId: versionId,
    stage: "internal", status: "approved", statusBefore: "draft", requestedBy: userIds.pm,
  });
  return id;
};
const statusAnd = (answer: { statusCode: number; json: () => unknown }) => [answer.statusCode, (answer.json() as { code?: string }).code];

describe("who sees which script (SCRIPTS-V2 §3)", () => {
  /** Newest last: a rule applied after the page was cut would leave the first pages short. */
  const CASES: [name: string, values: () => Partial<typeof scripts.$inferInsert>, sharedWith: Who[], seenBy: Who[]][] = [
    ["workspace", () => ({ visibility: "workspace" }), [], ["owner", "pm", "editor", "tasked", "writer"]],
    ["workspace, in a project they are not on", () => ({ visibility: "workspace", projectId: "p-out" }), [], ["owner", "pm", "editor", "tasked", "writer"]],
    ["project, staffed", () => ({ visibility: "project", projectId: "p-in" }), [], ["owner", "pm", "editor", "writer"]],
    ["project, another", () => ({ visibility: "project", projectId: "p-out" }), [], ["owner", "pm"]],
    ["project, without one", () => ({ visibility: "project" }), [], ["owner", "pm"]],
    ["project, another, their own", () => ({ visibility: "project", projectId: "p-out", createdByUserId: userIds.writer }), [], ["owner", "pm", "writer"]],
    ["restricted", () => ({ visibility: "restricted", projectId: "p-in" }), [], ["owner", "pm"]],
    ["restricted, shared", () => ({ visibility: "restricted", projectId: "p-out" }), ["editor"], ["owner", "pm", "editor"]],
    ["restricted, named in the old list alone", () => ({ visibility: "restricted", allowedUserIds: [userIds.editor] }), [], ["owner", "pm"]],
    ["archived", () => ({ visibility: "workspace", archivedAt: new Date() }), [], ["owner", "pm", "editor", "tasked", "writer"]],
    ["deleted", () => ({ visibility: "workspace", deletedAt: new Date() }), [], []],
  ];
  const ids = new Map<string, string>();
  beforeAll(async () => {
    for (const [at, [name, values, sharedWith]] of CASES.entries()) {
      ids.set(name, await makeScript({ title: `oracle ${name}`, updatedAt: new Date(Date.UTC(2026, 0, 1, 0, at)), ...values() }, sharedWith));
    }
  });
  const paged = async (who: Who, query: string) => {
    const found: { id: string; archivedAt: string | null }[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const answer = await as(who, "GET", `/scripts?limit=2${query}${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      expect(answer.statusCode, answer.body).toBe(200);
      const body: { scripts: typeof found; nextCursor: string | null } = answer.json();
      if (body.nextCursor !== null) expect(body.scripts).toHaveLength(2);
      found.push(...body.scripts);
      cursor = body.nextCursor;
    } while (cursor !== null && ++pages < 50);
    return found;
  };

  it.each(WHO.filter((who) => who !== "client"))("%s: the list, page by page and whole, and each script by itself say the same", async (who) => {
    const seen = CASES.filter(([, , , by]) => by.includes(who)).map(([name]) => ids.get(name)!);
    const mine = (rows: { id: string }[]) => rows.map((row) => row.id).filter((id) => [...ids.values()].includes(id)).sort();
    const archived = ids.get("archived")!;
    expect(mine(await paged(who, "&search=oracle"))).toEqual(seen.filter((id) => id !== archived).sort());
    expect((await paged(who, "&search=oracle&archived=true")).map((row) => row.id)).toEqual(seen.filter((id) => id === archived));
    expect(mine(((await as(who, "GET", "/scripts")).json() as { scripts: { id: string }[] }).scripts)).toEqual([...seen].sort());
    for (const [name, id] of ids) {
      expect((await as(who, "GET", `/scripts/${id}`)).statusCode, name).toBe(seen.includes(id) ? 200 : 404);
    }
  });

  it("is newest first, filtered by project, status and words, and refuses another list's cursor", async () => {
    const [idea, shot] = [await makeScript({ title: "Zebra one", projectId: "p-in" }), await makeScript({ title: "Two", plainText: "a zebra 100%", productionStatus: "shot" })];
    const of = async (query: string) => (await paged("pm", query)).map((row) => row.id);
    expect(await of("&search=zebra")).toEqual([shot, idea]);
    expect(await of("&search=zebra&status=shot")).toEqual([shot]);
    expect(await of("&search=zebra&projectId=p-in")).toEqual([idea]);
    expect(await of("&search=100%25")).toEqual([shot]);
    expect(await of("&search=1_0%25")).toEqual([]);
    const first = (await as("pm", "GET", "/scripts?limit=1")).json() as { nextCursor: string };
    expect(statusAnd(await as("pm", "GET", `/scripts?limit=1&status=shot&cursor=${first.nextCursor}`))).toEqual([400, "INVALID_CURSOR"]);
  });

  it("answers a page of fifty with as many queries as a page of one", async () => {
    await Promise.all(Array.from({ length: 50 }, (_, n) => makeScript({ title: `many ${n}`, visibility: "restricted" }, ["editor"])));
    await analyzeTestDatabase();
    const cost = (limit: number) => queriesOf(async () => expect(((await as("editor", "GET", `/scripts?search=many&limit=${limit}`)).json() as { scripts: object[] }).scripts).toHaveLength(limit));
    expect(await cost(50)).toBe(await cost(1));
  });

  it("a hidden script answers every route as an unknown one does", async () => {
    const hidden = await makeScript({ visibility: "restricted" });
    await handle.db.insert(scriptVersions).values({ id: "hidden-version", workspaceId: "a", scriptId: hidden, versionNumber: 1, title: "Pilot", label: "v1", content: [] });
    const routes = (script: string, version: string): [Who, "GET" | "POST" | "PATCH" | "PUT" | "DELETE", string, object?][] => [
      ["writer", "GET", `/scripts/${script}`],
      ["writer", "PATCH", `/scripts/${script}`, { title: "Taken" }],
      ["writer", "DELETE", `/scripts/${script}?expectedRowVersion=0`],
      ["writer", "PUT", `/scripts/${script}/access`, { visibility: "workspace", userIds: [], expectedRowVersion: 0 }],
      ["writer", "GET", `/scripts/${script}/versions`],
      ["writer", "POST", `/scripts/${script}/versions`, { label: "v2" }],
      ["writer", "POST", `/scripts/${script}/versions/${version}/restore`],
      ["editor", "POST", `/scripts/${script}/comments`, { blockId: "b", body: "Hi" }],
      ["editor", "GET", `/script-versions/${version}`],
      ["editor", "GET", `/script-versions/${version}/diff?against=${version}`],
    ];
    const unknown = routes("nope", "nope");
    for (const [at, [who, method, url, body]] of routes(hidden, "hidden-version").entries()) {
      const answer = await as(who, method, url, body);
      expect(answer.statusCode, `${method} ${url}`).toBe(404);
      const [, , same, sameBody] = unknown[at]!;
      expect(answer.json(), `${method} ${url}`).toEqual((await as(who, method, same, sameBody)).json());
    }
    expect((await rowOf(hidden)).title).toBe("Pilot");
    expect(live.read).not.toHaveBeenCalled();
    expect(live.restore).not.toHaveBeenCalled();
  });
});

describe("creating and changing a script", () => {
  it("is for managers and scriptwriters, in a project they may open", async () => {
    expect((await as("editor", "POST", "/scripts", { title: "New" })).statusCode).toBe(403);
    expect(statusAnd(await as("writer", "POST", "/scripts", { title: "New", projectId: "p-out" }))).toEqual([404, "PROJECT_NOT_FOUND"]);
    const made = await as("writer", "POST", "/scripts", {
      title: "New", projectId: "p-in", visibility: "restricted", allowedUserIds: [userIds.editor], hook: "Did you know", targetPlatform: "Reels", targetDurationSeconds: 45,
    });
    expect(made.statusCode, made.body).toBe(201);
    const { script } = made.json() as { script: { id: string } };
    expect(script).toMatchObject({ rowVersion: 0, productionStatus: "idea", hook: "Did you know", targetPlatform: "Reels", targetDurationSeconds: 45, archivedAt: null });
    expect((await as("editor", "GET", `/scripts/${script.id}`)).statusCode).toBe(200);
    expect((await as("tasked", "GET", `/scripts/${script.id}`)).statusCode).toBe(404);
    expect(await auditOf(script.id)).toMatchObject([{ action: "script.created", actorUserId: userIds.writer }]);
  });

  it("refuses an old copy with the current one, and takes a change without a number as the present web sends it", async () => {
    const id = await makeScript();
    expect((await as("writer", "PATCH", `/scripts/${id}`, { title: "Second", expectedRowVersion: 0 })).json()).toMatchObject({ script: { title: "Second", rowVersion: 1 } });
    const stale = await as("writer", "PATCH", `/scripts/${id}`, { title: "Third", expectedRowVersion: 0 });
    expect(statusAnd(stale)).toEqual([409, "STALE_RESOURCE"]);
    expect(stale.body).toContain("Second");
    expect(stale.body).not.toContain("yjsState");
    expect((await as("writer", "PATCH", `/scripts/${id}`, { title: "Third" })).json()).toMatchObject({ script: { title: "Third", rowVersion: 2 } });
  });

  it("sets where the work stands, but never Approved: a review does", async () => {
    const id = await makeScript();
    expect((await as("writer", "PATCH", `/scripts/${id}`, { productionStatus: "shot" })).json()).toMatchObject({ script: { productionStatus: "shot" } });
    expect(statusAnd(await as("pm", "PATCH", `/scripts/${id}`, { productionStatus: "approved" }))).toEqual([409, "STATUS_SET_BY_REVIEW"]);
    expect((await rowOf(id)).productionStatus).toBe("shot");
  });

  it("moves to a project the caller may open, tells who has it open, and stays once reviewed", async () => {
    const id = await makeScript({ visibility: "project", createdByUserId: userIds.writer });
    expect(statusAnd(await as("writer", "PATCH", `/scripts/${id}`, { projectId: "p-out" }))).toEqual([404, "PROJECT_NOT_FOUND"]);
    expect((await as("writer", "PATCH", `/scripts/${id}`, { projectId: "p-in" })).statusCode).toBe(200);
    expect(live.accessChanged.mock.calls).toEqual([["a", id]]);
    const reviewed = await makeReviewed();
    for (const projectId of ["p-out", null]) {
      expect(statusAnd(await as("pm", "PATCH", `/scripts/${reviewed}`, { projectId }))).toEqual([409, "SCRIPT_HAS_REVIEW_HISTORY"]);
    }
    expect(statusAnd(await as("pm", "POST", `/scripts/${reviewed}/convert-to-project`, { idempotencyKey: randomUUID() }))).toEqual([409, "SCRIPT_HAS_REVIEW_HISTORY"]);
    expect((await as("pm", "PATCH", `/scripts/${reviewed}`, { projectId: "p-in", title: "Same place" })).statusCode).toBe(200);
  });
});

describe("sharing (`manage_access`)", () => {
  const put = (who: Who, id: string, visibility: string, people: string[], expectedRowVersion = 0) =>
    as(who, "PUT", `/scripts/${id}/access`, { visibility, userIds: people, expectedRowVersion });

  it("a manager or the creator names people; they see it, and those left out do not, at once", async () => {
    const id = await makeScript({ createdByUserId: userIds.writer, visibility: "workspace" });
    const shared = await put("writer", id, "restricted", [userIds.editor, userIds.editor]);
    expect(shared.json()).toMatchObject({ script: { visibility: "restricted", allowedUserIds: [userIds.editor], rowVersion: 1 } });
    expect(live.accessChanged.mock.calls).toEqual([["a", id]]);
    expect((await as("editor", "GET", `/scripts/${id}`)).statusCode).toBe(200);
    expect((await put("pm", id, "restricted", [userIds.tasked], 1)).statusCode).toBe(200);
    expect((await as("editor", "GET", `/scripts/${id}`)).statusCode).toBe(404);
    expect((await as("tasked", "GET", `/scripts/${id}`)).statusCode).toBe(200);
    expect(await auditOf(id)).toEqual([
      { action: "script.access_changed", actorUserId: userIds.writer, metadata: { before: "workspace", after: "restricted", added: [userIds.editor], removed: [] } },
      { action: "script.access_changed", actorUserId: userIds.pm, metadata: { before: "restricted", after: "restricted", added: [userIds.tasked], removed: [userIds.editor] } },
    ]);
  });

  it("is refused to anyone else, for people who are not on the team, and for an old copy", async () => {
    const id = await makeScript();
    for (const who of ["writer", "editor"] as const) expect((await put(who, id, "restricted", [])).statusCode).toBe(403);
    const [elsewhere] = await handle.db.select().from(users).where(eq(users.email, "owner@borealis.test"));
    for (const stranger of [userIds.client, elsewhere!.id, "nobody"]) {
      expect(statusAnd(await put("pm", id, "restricted", [userIds.editor, stranger]))).toEqual([422, "SCRIPT_MEMBER_INVALID"]);
    }
    expect(statusAnd(await put("pm", id, "restricted", [], 5))).toEqual([409, "STALE_RESOURCE"]);
    expect(await rowOf(id)).toMatchObject({ visibility: "workspace", rowVersion: 0 });
    expect(live.accessChanged).not.toHaveBeenCalled();
  });

  it("the present web's update needs the same right to change it, and none to send it back as it is", async () => {
    const id = await makeScript({ visibility: "workspace" });
    const same = await as("writer", "PATCH", `/scripts/${id}`, { title: "New title", visibility: "workspace", allowedUserIds: [] });
    expect(same.statusCode, same.body).toBe(200);
    expect((await as("writer", "PATCH", `/scripts/${id}`, { visibility: "restricted" })).statusCode).toBe(403);
    expect((await as("writer", "PATCH", `/scripts/${id}`, { allowedUserIds: [userIds.writer] })).statusCode).toBe(403);
    expect((await as("pm", "PATCH", `/scripts/${id}`, { visibility: "restricted", allowedUserIds: [userIds.editor] })).statusCode).toBe(200);
    expect((await as("editor", "GET", `/scripts/${id}`)).statusCode).toBe(200);
    // Somebody who has left the studio since is in the old list still.
    await handle.db.update(scripts).set({ allowedUserIds: [userIds.editor, "left"] }).where(eq(scripts.id, id));
    const again = await as("pm", "PATCH", `/scripts/${id}`, { title: "Again", allowedUserIds: [userIds.editor, "left"] });
    expect(again.json()).toMatchObject({ script: { title: "Again", allowedUserIds: [userIds.editor, "left"] } });
  });
});

describe("versions", () => {
  it("a published one is what everyone has at that moment, not what was last stored", async () => {
    const id = await makeScript({ plainText: "stored a while ago", yjsState: "b2xk" });
    const now = snapshotOf(block("b1", "typed just now"), block("b2", "and this"));
    live.read.mockResolvedValue(now);
    const made = await as("writer", "POST", `/scripts/${id}/versions`, { label: "First" });
    expect(made.statusCode, made.body).toBe(201);
    expect(made.json()).toMatchObject({ version: { versionNumber: 1, label: "First", reason: "manual", plainText: "typed just now\nand this" } });
    expect(await versionsOf(id)).toMatchObject([{ yjsState: now.yjsState, plainText: now.plainText, content: now.content, createdByUserId: userIds.writer, reviewStatus: "draft", isClientVisible: false }]);
    expect(live.read.mock.calls).toEqual([[id]]);
    expect(await auditOf(id)).toEqual([{ action: "script.version_published", actorUserId: userIds.writer, metadata: { versionId: expect.any(String), versionNumber: 1 } }]);
  });

  it("each keeps the name its script had when it was published", async () => {
    const id = await makeScript({ title: "Pilot" });
    const publish = () => as("writer", "POST", `/scripts/${id}/versions`, { label: "Take" });
    // Renamed while the live server was being asked: what counts is the name under the lock.
    live.read.mockImplementationOnce(async () => {
      await handle.db.update(scripts).set({ title: "Pilot, cut down" }).where(eq(scripts.id, id));
      return snapshotOf(block("b1", "One"));
    });
    await publish();
    expect((await as("writer", "PATCH", `/scripts/${id}`, { title: "Series opener" })).statusCode).toBe(200);
    await publish();
    expect((await versionsOf(id)).map(({ versionNumber, title }) => [versionNumber, title])).toEqual([[1, "Pilot, cut down"], [2, "Series opener"]]);
    const { versions } = (await as("editor", "GET", `/scripts/${id}/versions`)).json() as { versions: { title: string }[] };
    expect(versions.map(({ title }) => title)).toEqual(["Series opener", "Pilot, cut down"]);
  });

  it("publishing tells the team how many blocks nobody outside will get", async () => {
    const id = await makeScript();
    const card: ScriptBlock = { id: "task", type: "taskReference", props: { taskId: "t" }, children: [block("under", "Below the card")] };
    live.read.mockResolvedValueOnce(snapshotOf(block("b1", "Text"), card));
    expect((await as("writer", "POST", `/scripts/${id}/versions`, { label: "Card" })).json()).toMatchObject({ strippedBlockCount: 2 });
    expect((await as("writer", "POST", `/scripts/${id}/versions`, { label: "Text" })).json()).toMatchObject({ strippedBlockCount: 0 });
  });

  it("two at once are two numbers", async () => {
    const id = await makeScript();
    const made = await Promise.all(Array.from({ length: 6 }, (_, n) => as(n % 2 ? "pm" : "writer", "POST", `/scripts/${id}/versions`, { label: `Take ${n}` })));
    expect(made.map((answer) => answer.statusCode)).toEqual(Array(6).fill(201));
    expect((await versionsOf(id)).map((version) => version.versionNumber)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("nothing is published when the live server does not answer, nor of a script archived meanwhile", async () => {
    const id = await makeScript();
    live.read.mockRejectedValueOnce(new ApiHttpError(503, "LIVE_SCRIPT_UNAVAILABLE", "No."));
    expect(statusAnd(await as("writer", "POST", `/scripts/${id}/versions`, { label: "x" }))).toEqual([503, "LIVE_SCRIPT_UNAVAILABLE"]);
    live.read.mockImplementationOnce(async () => {
      await handle.db.update(scripts).set({ archivedAt: new Date() }).where(eq(scripts.id, id));
      return snapshotOf(block("b1", "late"));
    });
    expect(statusAnd(await as("writer", "POST", `/scripts/${id}/versions`, { label: "x" }))).toEqual([409, "SCRIPT_ARCHIVED"]);
    expect(await versionsOf(id)).toEqual([]);
  });

  it("are listed newest first in pages, opened one by one, and compared block by block", async () => {
    const id = await makeScript();
    const texts = [
      [block("a", "Cold open"), block("b", "He enters"), block("c", "Cut")],
      [block("a", "Cold open"), block("n", "A dog barks"), block("b", "She enters")],
    ];
    for (const blocks of texts) {
      live.read.mockResolvedValueOnce(snapshotOf(...blocks));
      await as("writer", "POST", `/scripts/${id}/versions`, { label: "Take" });
    }
    await handle.db.insert(scriptVersions).values({ id: `old-${id}`, workspaceId: "a", scriptId: id, versionNumber: 3, title: "Pilot", label: "Old", reason: "restore", plainText: "Cold open\nCut", createdAt: new Date(Date.now() + 1_000) });
    type Listed = { versions: { id: string; versionNumber: number; isPublished: boolean; plainText?: string }[]; nextCursor: string | null };
    const first = (await as("editor", "GET", `/scripts/${id}/versions?limit=2`)).json() as Listed;
    const second = (await as("editor", "GET", `/scripts/${id}/versions?limit=2&cursor=${first.nextCursor}`)).json() as Listed;
    const all = [...first.versions, ...second.versions];
    expect(all.map((version) => [version.versionNumber, version.isPublished])).toEqual([[3, false], [2, true], [1, true]]);
    expect([second.nextCursor, all.some((version) => "plainText" in version || "content" in version)]).toEqual([null, false]);

    const [three, two, one] = all.map((version) => version.id);
    const opened = await as("editor", "GET", `/script-versions/${two}`);
    expect(opened.json()).toMatchObject({ version: { versionNumber: 2, content: texts[1], _perm: { actions: expect.arrayContaining(["view", "comment_internal"]) } } });
    expect(opened.body).not.toContain("yjsState");

    const compare = async (now: string, then: string) => ((await as("editor", "GET", `/script-versions/${now}/diff?against=${then}`)).json() as { changes: object[] }).changes;
    expect(await compare(two!, one!)).toEqual([
      { blockId: "a", type: "paragraph", change: "same", before: "Cold open", after: "Cold open" },
      { blockId: "n", type: "paragraph", change: "added", before: null, after: "A dog barks" },
      { blockId: "b", type: "paragraph", change: "changed", before: "He enters", after: "She enters" },
      { blockId: "c", type: "paragraph", change: "removed", before: "Cut", after: null },
    ]);
    // One of before 0027 has no blocks: line by line.
    expect((await compare(three!, one!)).map((change) => { const { change: how, before, after } = change as Record<string, string>; return [how, before ?? after]; }))
      .toEqual([["same", "Cold open"], ["removed", "He enters"], ["same", "Cut"]]);
    const other = await makeScript();
    await as("writer", "POST", `/scripts/${other}/versions`, { label: "Other" });
    expect((await as("pm", "GET", `/script-versions/${two}/diff?against=${(await versionsOf(other))[0]!.id}`)).statusCode).toBe(404);
  });

  it("a restore goes to the live server with who asked, and its refusals are answered", async () => {
    const [id, other] = [await makeScript({ title: "Restored" }), await makeScript()];
    await as("writer", "POST", `/scripts/${id}/versions`, { label: "First" });
    await as("writer", "POST", `/scripts/${other}/versions`, { label: "Other" });
    const [[version], [foreign]] = [await versionsOf(id), await versionsOf(other)];
    const restore = (who: Who, versionId: string) => as(who, "POST", `/scripts/${id}/versions/${versionId}/restore`);
    const done = await restore("writer", version!.id);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ script: { id, title: "Restored" } });
    expect(live.restore.mock.calls).toEqual([[expect.objectContaining({ scriptId: id, versionId: version!.id, actorUserId: userIds.writer })]]);

    expect((await restore("editor", version!.id)).statusCode).toBe(403);
    for (const missing of ["nope", foreign!.id]) expect(statusAnd(await restore("writer", missing))).toEqual([404, "VERSION_NOT_FOUND"]);
    await handle.db.update(scripts).set({ archivedAt: new Date() }).where(eq(scripts.id, id));
    expect(statusAnd(await restore("writer", version!.id))).toEqual([409, "SCRIPT_ARCHIVED"]);
    expect(live.restore).toHaveBeenCalledTimes(1);
  });
});

describe("archive and delete", () => {
  it("an archived script is read, not changed, until it is put back; managers do both", async () => {
    const id = await makeScript({ createdByUserId: userIds.writer });
    expect((await as("writer", "POST", `/scripts/${id}/archive`, { expectedRowVersion: 0 })).statusCode).toBe(403);
    expect((await as("pm", "POST", `/scripts/${id}/archive`, { expectedRowVersion: 0 })).json()).toMatchObject({ script: { archivedAt: expect.any(String), rowVersion: 1 } });
    expect(statusAnd(await as("pm", "POST", `/scripts/${id}/archive`, { expectedRowVersion: 1 }))).toEqual([409, "SCRIPT_ARCHIVED"]);
    expect((await as("writer", "GET", `/scripts/${id}`)).statusCode).toBe(200);
    expect((await as("writer", "PATCH", `/scripts/${id}`, { title: "No" })).statusCode).toBe(409);
    expect((await as("pm", "POST", `/scripts/${id}/convert-to-project`, { idempotencyKey: randomUUID() })).statusCode).toBe(409);
    expect(statusAnd(await as("pm", "POST", `/scripts/${id}/unarchive`, { expectedRowVersion: 0 }))).toEqual([409, "STALE_RESOURCE"]);
    expect((await as("pm", "POST", `/scripts/${id}/unarchive`, { expectedRowVersion: 1 })).json()).toMatchObject({ script: { archivedAt: null, rowVersion: 2 } });
    expect(statusAnd(await as("pm", "POST", `/scripts/${id}/unarchive`, { expectedRowVersion: 2 }))).toEqual([409, "SCRIPT_NOT_ARCHIVED"]);
    expect(live.accessChanged.mock.calls).toEqual([["a", id], ["a", id]]);
    expect((await auditOf(id)).map((entry) => entry.action)).toEqual(["script.archived", "script.unarchived"]);
  });

  it("the creator or a manager deletes it: gone everywhere, closed for who has it open, kept in the database", async () => {
    const id = await makeScript({ createdByUserId: userIds.writer, title: "Going" });
    expect((await as("editor", "DELETE", `/scripts/${id}?expectedRowVersion=0`)).statusCode).toBe(403);
    expect(statusAnd(await as("writer", "DELETE", `/scripts/${id}?expectedRowVersion=4`))).toEqual([409, "STALE_RESOURCE"]);
    expect((await as("writer", "DELETE", `/scripts/${id}?expectedRowVersion=0`)).statusCode).toBe(200);
    expect(live.accessChanged.mock.calls).toEqual([["a", id]]);
    expect((await rowOf(id)).deletedAt).toBeInstanceOf(Date);
    for (const answer of [await as("owner", "GET", `/scripts/${id}`), await as("owner", "POST", `/scripts/${id}/approve`, { decision: "approved" }), await as("owner", "POST", `/scripts/${id}/convert-to-project`, { idempotencyKey: randomUUID() })]) {
      expect(answer.statusCode).toBe(404);
    }
    expect((await as("owner", "GET", "/scripts")).body).not.toContain(id);
    expect((await auditOf(id)).map((entry) => entry.action)).toEqual(["script.deleted"]);
  });

  it("one that was reviewed stays, whoever asks", async () => {
    const id = await makeReviewed();
    for (const who of ["owner", "writer"] as const) {
      expect(statusAnd(await as(who, "DELETE", `/scripts/${id}?expectedRowVersion=0`))).toEqual([409, "SCRIPT_HAS_REVIEW_HISTORY"]);
    }
    expect((await rowOf(id)).deletedAt).toBeNull();
  });
});

it("in a read-only workspace scripts are read and nothing about them changes", async () => {
  const id = await makeScript({ createdByUserId: userIds.writer });
  await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
  try {
    expect((await as("writer", "GET", `/scripts/${id}`)).statusCode).toBe(200);
    expect((await as("writer", "GET", `/scripts/${id}/versions`)).statusCode).toBe(200);
    for (const [method, url, body] of [
      ["PATCH", "", { title: "No" }],
      ["PUT", "/access", { visibility: "workspace", userIds: [], expectedRowVersion: 0 }],
      ["POST", "/versions", { label: "No" }],
      ["DELETE", "?expectedRowVersion=0", undefined],
    ] as const) {
      expect((await as("pm", method, `/scripts/${id}${url}`, body)).statusCode, `${method} ${url}`).toBe(403);
    }
  } finally {
    await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
  }
});

describe("comments beside the text (SV5)", () => {
  const note = (who: Who, script: string, blockId = "b1", body = "Cut this") => as(who, "POST", `/scripts/${script}/comments`, { blockId, body });
  const listed = async (script: string) => ((await as("pm", "GET", `/scripts/${script}`)).json() as { comments: Record<string, unknown>[] }).comments;
  const row = async (id: string) => (await handle.db.select().from(comments).where(eq(comments.id, id)))[0]!;

  it("are the team's, kept with every other comment, and answered as the web already knows them", async () => {
    const script = await makeScript({ visibility: "workspace" });
    const said = await note("editor", script);
    expect(said.statusCode, said.body).toBe(201);
    const { comment } = said.json() as { comment: { id: string } };
    expect(comment).toEqual({
      id: expect.any(String), workspaceId: "a", scriptId: script, blockId: "b1", authorUserId: userIds.editor, authorName: "Person editor", body: "Cut this",
      resolvedAt: null, resolvedByUserId: null, createdAt: expect.any(String),
    });
    expect(await row(comment.id)).toMatchObject({ audience: "internal", scriptId: script, scriptVersionId: null, scriptBlockId: "b1", plainText: "Cut this", versionId: null, taskId: null, frame: null });
    expect(await handle.db.select().from(scriptComments).where(eq(scriptComments.scriptId, script))).toEqual([]);
    const { workspaceId: _w, scriptId: _s, resolvedByUserId: _r, ...inList } = comment as Record<string, unknown>;
    void [_w, _s, _r];
    expect(await listed(script)).toEqual([inList]);
  });

  it("the list has the draft's own, oldest first: none deleted, none on a published version", async () => {
    const script = await makeScript({ visibility: "workspace" });
    const versionId = randomUUID();
    await handle.db.insert(scriptVersions).values({ id: versionId, workspaceId: "a", scriptId: script, versionNumber: 1, title: "Pilot", label: "v1", content: [] });
    const base = { workspaceId: "a", scriptId: script, scriptBlockId: "b1", authorUserId: userIds.pm, body: {}, audience: "internal" as const };
    const [second, first, gone, onVersion] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await handle.db.insert(comments).values([
      { ...base, id: second, plainText: "second", createdAt: new Date(2_000) },
      { ...base, id: first, plainText: "first", createdAt: new Date(1_000) },
      { ...base, id: gone, plainText: "gone", deletedAt: new Date() },
      { ...base, id: onVersion, plainText: "to the client", scriptVersionId: versionId, audience: "client" },
    ]);
    expect((await listed(script)).map(({ body }) => body)).toEqual(["first", "second"]);
  });

  it("anyone on the team resolves one, once, and the history says who", async () => {
    const script = await makeScript({ visibility: "workspace" });
    const { comment } = (await note("editor", script)).json() as { comment: { id: string } };
    const resolve = (who: Who, id = comment.id, of = script) => as(who, "PATCH", `/scripts/${of}/comments/${id}/resolve`);
    expect((await resolve("writer")).statusCode).toBe(200);
    const { resolvedAt } = await row(comment.id);
    expect(resolvedAt).not.toBeNull();
    // Again changes nothing: not the time, and no second line of history.
    expect((await resolve("pm")).statusCode).toBe(200);
    expect((await row(comment.id)).resolvedAt).toEqual(resolvedAt);
    const audit = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, comment.id));
    expect(audit).toMatchObject([{ action: "comment.resolved", actorUserId: userIds.writer, metadata: { scriptId: script } }]);
    const { auditLogs: history } = (await as("owner", "GET", "/audit-logs")).json() as { auditLogs: { targetId: string; target: object }[] };
    expect(history.find((entry) => entry.targetId === comment.id)?.target).toMatchObject({ type: "comment", name: "Pilot", versionId: null });
  });

  it("one on a published version is not the draft's to resolve", async () => {
    const script = await makeScript({ visibility: "workspace" });
    const [versionId, onVersion] = [randomUUID(), randomUUID()];
    await handle.db.insert(scriptVersions).values({ id: versionId, workspaceId: "a", scriptId: script, versionNumber: 1, title: "Pilot", label: "v1", content: [] });
    await handle.db.insert(comments).values({ id: onVersion, workspaceId: "a", scriptId: script, scriptVersionId: versionId, scriptBlockId: "b1", authorUserId: userIds.pm, body: {}, plainText: "x", audience: "internal" });
    expect(statusAnd(await as("pm", "PATCH", `/scripts/${script}/comments/${onVersion}/resolve`))).toEqual([404, "COMMENT_NOT_FOUND"]);
    expect((await row(onVersion)).resolvedAt).toBeNull();
  });

  it("one of another script, of a hidden one, of a task or that never was is 404, and stays open", async () => {
    const script = await makeScript({ visibility: "workspace" });
    const other = await makeScript({ visibility: "workspace" });
    const hidden = await makeScript({ visibility: "restricted" });
    const { comment } = (await note("pm", other)).json() as { comment: { id: string } };
    const inHidden = ((await note("pm", hidden)).json() as { comment: { id: string } }).comment;
    const onTask = randomUUID();
    await handle.db.insert(comments).values({ id: onTask, workspaceId: "a", taskId: "task-a", authorUserId: userIds.pm, body: {}, plainText: "x", audience: "internal" });
    for (const [of, id] of [[script, comment.id], [script, inHidden.id], [hidden, inHidden.id], [script, onTask], [script, "nope"]] as const) {
      expect((await as("editor", "PATCH", `/scripts/${of}/comments/${id}/resolve`)).statusCode, `${of} ${id}`).toBe(404);
    }
    for (const id of [comment.id, inHidden.id, onTask]) expect((await row(id)).resolvedAt).toBeNull();
    expect((await note("editor", hidden)).statusCode).toBe(404);
  });
});
