/**
 * Scripts for clients and guests (SCRIPTS-V2-PLAN §3, SV7): a published version that is shown to
 * them, and nothing else. Whatever may not reach them is written with SECRET in it.
 */
import { randomUUID } from "node:crypto";
import {
  auditLogs, clientProjectAccess, clients, comments, deliverables, eq, outboxEvents, projects, scripts, scriptVersions, shareLinks, versions,
} from "@repo/db/testing";
import type { ScriptBlock } from "@repo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guestCodes, handle } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { queriesOf } from "../test/queries.js";
import { as, decide, decisionsOf, ids, json, requestRow, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";
import { addVersion, openOnScript, scriptRow, scriptVersionRow, scriptWorld } from "../test/script-reviews.js";

const GINA = { name: "Gina", email: "gina@client.test" };
const SHOWN = { isClientVisible: true };
const DELETED = { deletedAt: new Date(), purgeAfter: new Date(Date.now() + 86_400_000) };
const outcome = (answer: { statusCode: number; body: string }) => {
  const body = JSON.parse(answer.body) as { code?: string; reason?: string };
  return [answer.statusCode, body.code === "FORBIDDEN" ? body.reason : body.code];
};
const paragraph = (id: string, text: string, children: ScriptBlock[] = []): ScriptBlock => ({ id, type: "paragraph", props: {}, content: [{ type: "text", text, styles: {} }], children });
const card = (id: string, type: string, props: ScriptBlock["props"]): ScriptBlock => ({ id, type, props: { title: "SECRET", url: "https://secret.test", ...props }, children: [] });

/** The client may open `seen`; `unseen` has nothing for them. */
let seen: Awaited<ReturnType<typeof world>>;
let unseen: Awaited<ReturnType<typeof world>>;
let document: ScriptBlock[] = [];

beforeAll(async () => {
  await startReviewsHarness();
  seen = await world();
  unseen = await world();
  await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, unseen.versionId));
  await handle.db.update(deliverables).set({ name: "SECRET cut" }).where(eq(deliverables.id, unseen.deliverableId));
  document = [
    paragraph("p1", "EXT. PIER - DAWN", [card("task", "taskReference", { taskId: seen.taskId }), paragraph("p2", "She waits.")]),
    { id: "scene", type: "scriptSection", props: { title: "Scene 1", durationSeconds: "15", notes: "SECRET" }, children: [] },
    card("open", "videoEmbed", { deliverableId: seen.deliverableId, versionId: seen.versionId }),
    card("closed", "videoEmbed", { deliverableId: unseen.deliverableId }),
    card("mixed", "videoEmbed", { deliverableId: seen.deliverableId, versionId: unseen.versionId }),
    card("old", "videoEmbed", {}),
    card("raw", "assetCard", { kind: "project_file", assetId: randomUUID() }),
    card("new", "somethingNew", {}),
  ];
}, 90_000);
afterAll(stopHarness);

/** A script whose only version the client sees. */
const shown = (set: Parameters<typeof scriptWorld>[0] = {}, version: Parameters<typeof scriptWorld>[1] = {}) => scriptWorld(set, { ...SHOWN, content: document, label: "SECRET label", plainText: "SECRET", ...version });
const open = (who: Who, versionId: string) => as(who, "GET", `/script-versions/${versionId}`);
const blockIds = (blocks: readonly ScriptBlock[]): string[] => blocks.flatMap((block) => [block.id, ...blockIds(block.children)]);
const said = (body: string, over: object = {}) => ({ body, ...over });
const write = (who: Who, versionId: string, body: object) => as(who, "POST", `/script-versions/${versionId}/comments`, body);
const read = async (who: Who, versionId: string) => {
  const answer = await as(who, "GET", `/script-versions/${versionId}/comments`);
  expect(answer.statusCode, answer.body).toBe(200);
  return json(answer).comments as Record<string, unknown>[];
};
const portal = async (who: Who, query = "") => {
  const answer = await as(who, "GET", `/portal/scripts${query}`);
  expect(answer.statusCode, answer.body).toBe(200);
  return json(answer) as { scripts: Record<string, unknown>[]; nextCursor: string | null };
};
/** A script the client has no way to, one for each reason, with the id of its version. */
const HIDDEN: Record<string, () => Promise<{ scriptId: string; versionId: string }>> = {
  "not shown to the client": () => shown({}, { isClientVisible: false }),
  "a copy kept before a restore": () => shown({}, { reason: "restore" }),
  "of before versions held blocks": () => shown({}, { content: null }),
  "of an archived script": () => shown({ archivedAt: new Date() }),
  "of a deleted script": () => shown({ deletedAt: new Date() }),
  "of a script in no project": () => shown({ projectId: null }),
  "in a project without a grant": async () => {
    const id = randomUUID();
    await handle.db.insert(projects).values({ id, workspaceId: "a", name: "Other", clientId: "client-a" });
    return shown({ projectId: id });
  },
  "in another client's project, with an old grant": async () => {
    const [id, clientId] = [randomUUID(), randomUUID()];
    await handle.db.insert(clients).values({ id: clientId, workspaceId: "a", name: "Else", contactEmail: "else@client.test" });
    await handle.db.insert(projects).values({ id, workspaceId: "a", name: "Theirs", clientId });
    await handle.db.insert(clientProjectAccess).values({ id: randomUUID(), workspaceId: "a", clientId: "client-a", memberId: "m-client", projectId: id });
    return shown({ projectId: id });
  },
};

describe("what a client opens", () => {
  it("the version, by the fields named here, with a video they may open and no other block", async () => {
    const w = await shown({ title: "Opening", plainText: "SECRET draft", hook: "SECRET hook", productionStatus: "shot" });
    await handle.db.insert(comments).values({ id: randomUUID(), workspaceId: "a", scriptId: w.scriptId, scriptVersionId: w.versionId, authorUserId: ids.pm, body: {}, plainText: "SECRET note", audience: "internal" });
    const answer = await open("client", w.versionId);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.body).not.toContain("SECRET");
    expect(answer.body).not.toContain("secret");
    for (const id of [seen.taskId, unseen.deliverableId, unseen.versionId, w.scriptId]) expect(answer.body).not.toContain(id);
    const { version, videos, ...rest } = json(answer);
    expect(rest).toEqual({});
    expect(version).toEqual({
      id: w.versionId, title: "Opening", projectId: "project-a", versionNumber: 1, reviewStatus: "in_preparation", publishedAt: expect.any(String),
      content: expect.any(Array), openRequest: null, _perm: { actions: ["view", "comment", "comment_client"], rowVersion: 0 },
    });
    expect(blockIds(version.content)).toEqual(["p1", "p2", "scene", "open"]);
    expect(videos).toMatchObject({ deliverables: [{ id: seen.deliverableId, name: "Hero" }], versions: [{ id: seen.versionId, versionNumber: 1 }] });
  });

  it.each(Object.keys(HIDDEN))("nothing %s, in the words for one that never was", async (why) => {
    const { versionId } = await HIDDEN[why]!();
    const never = await open("client", randomUUID());
    expect(outcome(never)).toEqual([404, "VERSION_NOT_FOUND"]);
    for (const answer of [await open("client", versionId), await as("client", "GET", `/script-versions/${versionId}/comments`), await write("client", versionId, said("Hi"))]) {
      expect([answer.statusCode, answer.body]).toEqual([404, never.body]);
    }
    expect((await portal("client", "?limit=100")).scripts.map(({ id }) => id)).not.toContain(versionId);
  });

  it("nor anything of a project, for a client without a grant, and the comparison stays the team's", async () => {
    const w = await shown();
    expect((await open("client", w.versionId)).statusCode).toBe(200);
    expect((await open("client2", w.versionId)).statusCode).toBe(404);
    expect((await as("client", "GET", `/script-versions/${w.versionId}/diff?against=${w.versionId}`)).statusCode).toBe(403);
    expect((await as("client", "GET", `/scripts/${w.scriptId}`)).statusCode).toBe(403);
  });

  it("what the team does inside reads as in preparation; what the client is asked and said is theirs", async () => {
    const w = await shown();
    const status = async () => json(await open("client", w.versionId)).version;
    await openOnScript(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    expect(await status()).toMatchObject({ reviewStatus: "in_preparation", openRequest: null });
    const asked = await shown();
    const requestId = await openOnScript(asked, "pm", { stage: "client", reviewers: [{ userId: ids.client }] });
    const { version } = json(await open("client", asked.versionId));
    expect(version).toMatchObject({ reviewStatus: "awaiting_review", _perm: { actions: expect.arrayContaining(["approve", "request_changes"]) } });
    expect(version.openRequest).toEqual({ id: requestId, versionId: asked.versionId, stage: "client", status: "open", message: null, dueAt: null, requestedBy: { name: "pm", role: "project_manager" } });
    expect((await decide("client", requestId, { decision: "request_changes", reason: "Shorter" })).statusCode).toBe(201);
    expect(json(await open("client", asked.versionId)).version).toMatchObject({ reviewStatus: "changes_requested", openRequest: null });
  });

  it("the name it was published under, however the script is called by now", async () => {
    const w = await shown({ title: "Spring film" });
    const requestId = await openOnScript(w, "pm", { stage: "client", reviewers: [{ userId: ids.client }] });
    const { token } = await scriptLink(w.scriptId);
    const outside = async () => {
      const inbox = json(await as("client", "GET", "/inbox?tab=needs_review&limit=100")).items as { id: string; title: string }[];
      const list = (await portal("client", "?limit=100")).scripts;
      return [
        await open("client", w.versionId), await new Browser().view(token),
        list.filter(({ id }) => id === w.versionId), inbox.filter(({ id }) => id === requestId),
      ].map((answer) => ("body" in answer ? answer.body : JSON.stringify(answer)));
    };
    const before = await outside();
    for (const answer of before) expect(answer).toContain("Spring film");
    const renamed = await as("pm", "PATCH", `/scripts/${w.scriptId}`, { title: "SECRET working name" });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(await outside()).toEqual(before);
    // The team sees both.
    expect(json(await open("pm", w.versionId)).version).toMatchObject({ title: "Spring film" });
    expect(json(await as("pm", "GET", `/scripts/${w.scriptId}`)).script).toMatchObject({ title: "SECRET working name" });
  });

  it("two versions each under the name of their own", async () => {
    const w = await shown({ title: "First name" });
    const second = await addVersion(w.scriptId, 2, { ...SHOWN, title: "Second name" });
    await handle.db.update(scripts).set({ title: "SECRET third" }).where(eq(scripts.id, w.scriptId));
    const named = async (id: string) => json(await open("client", id)).version.title;
    expect([await named(w.versionId), await named(second)]).toEqual(["First name", "Second name"]);
    const { token } = await scriptLink(w.scriptId);
    expect(json(await new Browser().view(token)).script.version).toMatchObject({ id: second, title: "Second name" });
    expect((await portal("client", "?limit=100")).scripts.find(({ id }) => id === second)).toMatchObject({ title: "Second name" });
  });

  it("the team gets the answer it always got", async () => {
    const w = await shown();
    const { version, videos } = json(await open("pm", w.versionId));
    expect(videos).toBeUndefined();
    expect(version).toMatchObject({ label: "SECRET label", scriptId: w.scriptId, decisions: [] });
    expect(version.content).toHaveLength(document.length);
  });
});

describe("the client's list of scripts", () => {
  it("has each script once, at the newest version they may open, and opens exactly what it lists", async () => {
    const two = await shown({ title: "Two versions" }, { createdAt: new Date(Date.now() + 60_000) });
    const second = await addVersion(two.scriptId, 2, { ...SHOWN, createdAt: new Date(Date.now() + 120_000) });
    await addVersion(two.scriptId, 3, { createdAt: new Date(Date.now() + 180_000), label: "SECRET next" });
    await addVersion(two.scriptId, 4, { ...SHOWN, reason: "restore" });
    const answer = await as("client", "GET", "/portal/scripts?limit=100");
    expect(answer.body).not.toContain("SECRET");
    const { scripts: list } = json(answer) as { scripts: Record<string, unknown>[] };
    expect(list[0]).toEqual({
      id: second, title: "Two versions", project: { id: "project-a", name: expect.any(String) }, versionNumber: 2, reviewStatus: "in_preparation", publishedAt: expect.any(String),
    });
    expect(list.map(({ id }) => id)).not.toContain(two.versionId);

    const all = await handle.db.select({ id: scriptVersions.id, scriptId: scriptVersions.scriptId, number: scriptVersions.versionNumber }).from(scriptVersions);
    const newest = new Map<string, { id: string; number: number }>();
    for (const { id, scriptId, number } of all) {
      if ((await open("client", id)).statusCode === 200 && number > (newest.get(scriptId)?.number ?? 0)) newest.set(scriptId, { id, number });
    }
    expect(new Set(list.map(({ id }) => id))).toEqual(new Set([...newest.values()].map(({ id }) => id)));
  });

  it("comes in full pages that hold every one once and no gap for a hidden one, at the same cost however long", async () => {
    for (let n = 0; n < 4; n += 1) await shown();
    // The newest of all, so that they would take a place on the first page.
    for (const hidden of Object.values(HIDDEN)) {
      const { versionId } = await hidden();
      await handle.db.update(scriptVersions).set({ createdAt: new Date(Date.now() + 3_600_000) }).where(eq(scriptVersions.id, versionId));
    }
    const every = (await portal("client", "?limit=100")).scripts.map(({ id }) => id);
    const paged: unknown[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof portal>> = await portal("client", `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      paged.push(...page.scripts.map(({ id }) => id));
      cursor = page.nextCursor;
      if (cursor) expect(page.scripts).toHaveLength(2);
    } while (cursor);
    expect(paged).toEqual(every);
    const cost = (limit: number) => queriesOf(async () => void (await portal("client", `?limit=${limit}`)));
    const few = await cost(1);
    expect(few).toBeGreaterThan(0);
    expect(await cost(100)).toBe(few);
  });

  it("is empty for a client without a grant and for the team, who have their own", async () => {
    await shown();
    for (const who of ["client2", "pm", "writer"] as const) expect(await portal(who)).toEqual({ scripts: [], nextCursor: null });
  });
});

describe("comments on a version", () => {
  it("the client's are read by both sides, the team's own by the team alone", async () => {
    const w = await shown();
    const mine = await write("client", w.versionId, said("Shorter, please", { blockId: "p1" }));
    expect(mine.statusCode, mine.body).toBe(201);
    expect(json(mine).comment).toEqual({
      id: expect.any(String), parentId: null, blockId: "p1", body: expect.any(Object), plainText: "Shorter, please", author: { kind: "client", name: "client", role: "client_reviewer" },
      createdAt: expect.any(String), updatedAt: expect.any(String), resolvedAt: null, deleted: false, replyCount: 0, _perm: { actions: ["view", "comment", "resolve"] },
    });
    // Whatever a client, or staff who may not choose, asks for.
    expect((await write("client", w.versionId, said("Still outside", { visibility: "internal" }))).statusCode).toBe(201);
    expect(json(await write("editor", w.versionId, said("SECRET editor", { visibility: "client" }))).comment).toMatchObject({ visibility: "internal" });
    expect(json(await write("pm", w.versionId, said("SECRET pm"))).comment).toMatchObject({ visibility: "internal", blockId: null });
    expect(json(await write("pm", w.versionId, said("To you", { visibility: "client" }))).comment).toMatchObject({ visibility: "client", body: "To you" });
    expect((await read("client", w.versionId)).map(({ plainText }) => plainText)).toEqual(["Shorter, please", "Still outside", "To you"]);
    expect((await read("pm", w.versionId)).map(({ body }) => body)).toEqual(["Shorter, please", "Still outside", "SECRET editor", "SECRET pm", "To you"]);
    expect((await as("pm", "GET", `/scripts/${w.scriptId}`)).json()).toMatchObject({ comments: [] });
  });

  it("a reply follows its thread, and a client finds no thread of the team or of another version", async () => {
    const [w, other] = [await shown(), await shown()];
    const inside = json(await write("pm", w.versionId, said("SECRET"))).comment.id as string;
    const outside = json(await write("pm", w.versionId, said("Yours", { visibility: "client" }))).comment.id as string;
    expect(json(await write("editor", w.versionId, said("Answer", { parentId: outside }))).comment).toMatchObject({ visibility: "client", parentId: outside });
    for (const [versionId, parentId] of [[w.versionId, inside], [other.versionId, outside], [w.versionId, "nope"]] as const) {
      expect(outcome(await write("client", versionId, said("Hi", { parentId })))).toEqual([404, "COMMENT_NOT_FOUND"]);
    }
    expect((await read("client", w.versionId)).map(({ plainText, replyCount }) => [plainText, replyCount])).toEqual([["Yours", 1], ["Answer", 0]]);
  });

  it("a client's page has no gap, and no count, of what the team said among themselves", async () => {
    const w = await shown();
    const note = json(await write("pm", w.versionId, said("SECRET first"))).comment.id as string;
    await write("editor", w.versionId, said("SECRET reply", { parentId: note }));
    await write("client", w.versionId, said("Mine"));
    const page = json(await as("client", "GET", `/script-versions/${w.versionId}/comments?limit=1`));
    expect([page.comments.map((c: { plainText: string }) => c.plainText), page.nextCursor]).toEqual([["Mine"], null]);
    // The note goes to the client, the reply stays inside.
    expect((await as("pm", "PATCH", `/comments/${note}/audience`, { audience: "client" })).statusCode).toBe(200);
    expect((await read("client", w.versionId)).map(({ plainText, replyCount }) => [plainText, replyCount])).toEqual([["SECRET first", 0], ["Mine", 0]]);
    const { token } = await scriptLink(w.scriptId);
    const { script } = json(await new Browser().view(token));
    expect(script.comments.map((c: { plainText: string; replyCount: number }) => [c.plainText, c.replyCount])).toEqual([["SECRET first", 0], ["Mine", 0]]);
  });

  it("cost the same to read however many there are, for the team, the client and a guest", async () => {
    const costs = async (count: number) => {
      const w = await shown();
      const rows = Array.from({ length: count }, (_, n) => ({
        id: randomUUID(), workspaceId: "a", scriptId: w.scriptId, scriptVersionId: w.versionId, authorUserId: ids.pm!, body: {}, plainText: `Note ${n}`, audience: "client" as const,
      }));
      await handle.db.insert(comments).values(rows);
      const { token } = await scriptLink(w.scriptId, { lastOpenedAt: new Date() });
      const url = `/script-versions/${w.versionId}/comments?limit=100`;
      const read = (who: Who) => queriesOf(async () => void expect(json(await as(who, "GET", url)).comments).toHaveLength(count));
      return [await read("pm"), await read("client"), await queriesOf(async () => void expect(json(await new Browser().view(token)).script.comments).toHaveLength(count))];
    };
    const few = await costs(1);
    for (const cost of few) expect(cost).toBeGreaterThan(0);
    expect(await costs(50)).toEqual(few);
  });

  it("beside a block they see; one kept from them is as unknown as one that is not there, and is never named", async () => {
    const w = await shown();
    const never = await write("client", w.versionId, said("Hi", { blockId: "nope" }));
    expect(outcome(never)).toEqual([422, "BLOCK_NOT_FOUND"]);
    for (const blockId of ["task", "closed", "new"]) expect((await write("client", w.versionId, said("Hi", { blockId }))).body).toBe(never.body);
    expect(json(await write("pm", w.versionId, said("Look here", { blockId: "task", visibility: "client" }))).comment).toMatchObject({ blockId: "task" });
    expect(await read("client", w.versionId)).toMatchObject([{ plainText: "Look here", blockId: null }]);
  });

  it("a client resolves their own; a manager shows a note to them, and takes back none they may have read", async () => {
    const w = await shown();
    const own = json(await write("client", w.versionId, said("Mine"))).comment.id as string;
    const note = json(await write("pm", w.versionId, said("From the team"))).comment.id as string;
    const resolved = await as("client", "POST", `/comments/${own}/resolve`, {});
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect(json(resolved).comment).toMatchObject({ id: own, resolvedAt: expect.any(String) });
    expect((await as("client", "POST", `/comments/${note}/resolve`, {})).statusCode).toBe(404);
    const audience = (value: string) => as("pm", "PATCH", `/comments/${note}/audience`, { audience: value });
    const moved = await audience("client");
    expect([moved.statusCode, json(moved).comment]).toEqual([200, expect.objectContaining({ id: note, audience: "client" })]);
    expect((await read("client", w.versionId)).map(({ plainText }) => plainText)).toEqual(["Mine", "From the team"]);
    expect(outcome(await audience("internal"))).toEqual([409, "COMMENT_SEEN"]);
  });

  it.each(["hidden", "archived"] as const)("one that waited while the version was %s is refused", async (what) => {
    const w = await shown();
    const closing = () =>
      what === "hidden"
        ? as("pm", "PATCH", `/script-versions/${w.versionId}/visibility`, { isClientVisible: false, expectedRowVersion: 0 })
        : as("pm", "POST", `/scripts/${w.scriptId}/archive`, { expectedRowVersion: 0 });
    const [closed, commented] = await inOrder({ table: "scripts", id: w.scriptId }, closing, () => write("client", w.versionId, said("Hi")));
    expect([closed.statusCode, outcome(commented)]).toEqual([200, [404, "VERSION_NOT_FOUND"]]);
    expect(await handle.db.select().from(comments).where(eq(comments.scriptId, w.scriptId))).toEqual([]);
  });
});

const make = (who: Who, body: object) => as(who, "POST", "/share-links", { scope: "script", ...body });
const scriptLink = (scriptId: string, over: Partial<typeof shareLinks.$inferInsert> = {}) => makeLink({ scopeType: "script", scriptId, deliverableId: null, ...over });
const base = (token: string) => `/api/v1/share/${token}`;
const comment = (browser: Browser, token: string, versionId: string, body: object = said("Hi")) => browser.send("POST", `${base(token)}/script-versions/${versionId}/comments`, body);

describe("a link to a script", () => {
  it("is made by a manager, of a script with something to show, and is in the registry", async () => {
    const w = await shown({ title: "Linked" });
    const made = await make("pm", { scriptId: w.scriptId, canApprove: true });
    expect(made.statusCode, made.body).toBe(201);
    const { shareLink, token } = json(made);
    expect(shareLink).toMatchObject({ scope: "script", mode: "review", canApprove: true });
    expect((await new Browser().view(token)).statusCode).toBe(200);

    expect((await make("writer", { scriptId: w.scriptId })).statusCode).toBe(403);
    expect(outcome(await make("pm", {}))).toEqual([400, "SHARE_SCOPE_INCOMPLETE"]);
    for (const scriptId of ["script-b", randomUUID(), (await shown({ deletedAt: new Date() })).scriptId]) expect((await make("pm", { scriptId })).statusCode).toBe(404);
    for (const empty of [await shown({}, { isClientVisible: false }), await shown({}, { reason: "restore" }), await shown({ archivedAt: new Date() })]) {
      expect(outcome(await make("pm", { scriptId: empty.scriptId }))).toEqual([422, "EMPTY_SCOPE"]);
    }

    const listed = async (query: string) => (json(await as("pm", "GET", `/share-links?limit=100${query}`)).shareLinks as { id: string }[]).find(({ id }) => id === shareLink.id);
    const item = { scope: "script", scriptId: w.scriptId, assetId: null, projectId: null, status: "active", target: { type: "script", name: "Linked", projectId: "project-a" }, _perm: { actions: expect.arrayContaining(["share_link_revoke"]) } };
    for (const query of ["", "&projectId=project-a", "&scopeType=script"]) expect(await listed(query), query).toMatchObject(item);
    for (const query of ["&projectId=project-b", "&scopeType=project"]) expect(await listed(query), query).toBeUndefined();
    expect(json(await as("pm", "GET", `/share-links/${shareLink.id}`)).shareLink).toMatchObject(item);
    expect(json(await as("pm", "GET", `/share-links/${shareLink.id}/url`)).url).toContain(token);
    const [event] = (await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, shareLink.id)));
    expect(event).toMatchObject({ type: "share_link.created", payload: { scopeType: "script", deliverableId: null, projectId: null } });
    const audit = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, shareLink.id));
    expect(audit.map((row) => row.action)).toEqual(["share_link.created", "share_link.url_copied"]);

    await handle.db.update(scripts).set({ deletedAt: new Date() }).where(eq(scripts.id, w.scriptId));
    expect(await listed("")).toBeUndefined();
    expect((await as("pm", "GET", `/share-links/${shareLink.id}`)).statusCode).toBe(404);
  });

  it("shows that script's newest shown version, and no video in it: the link opens the script alone", async () => {
    const w = await shown({ title: "Opening" });
    const second = await addVersion(w.scriptId, 2, { ...SHOWN, content: document, label: "SECRET" });
    await addVersion(w.scriptId, 3, { content: [paragraph("x", "SECRET")] });
    await handle.db.insert(comments).values(
      ([["SECRET inside", "internal", second], ["For you", "client", second], ["SECRET of the first", "client", w.versionId]] as const).map(([plainText, audience, scriptVersionId]) => ({
        id: randomUUID(), workspaceId: "a", scriptId: w.scriptId, scriptVersionId, authorUserId: ids.pm, body: {}, plainText, audience,
      })),
    );
    const { token } = await scriptLink(w.scriptId);
    const answer = await new Browser().view(token);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.body).not.toContain("SECRET");
    for (const id of [seen.deliverableId, seen.versionId, seen.taskId, unseen.deliverableId, w.scriptId, w.versionId]) expect(answer.body).not.toContain(id);
    const { script, ...rest } = json(answer);
    expect(rest).toEqual({
      workspaceName: expect.any(String), scope: "script", mode: "review", requiresPasscode: false, requiresGuestEntry: true, guest: null,
      deliverables: [], versions: [], comments: [], nextCursor: null, canComment: true, canDecide: false, workspaceStatus: "active",
    });
    expect(Object.keys(script).sort()).toEqual(["comments", "version"]);
    expect(script.version).toMatchObject({ id: second, title: "Opening", versionNumber: 2, reviewStatus: "in_preparation", openRequest: null, _perm: { actions: ["view"] } });
    expect(blockIds(script.version.content)).toEqual(["p1", "p2", "scene"]);
    expect(script.comments).toMatchObject([{ plainText: "For you", author: { kind: "member", name: "pm" } }]);
  });

  it("shows nothing before its passcode, and nothing once the version is hidden or the script archived", async () => {
    const w = await shown({ title: "SECRET title" });
    const locked = await as("pm", "POST", "/share-links", { scope: "script", scriptId: w.scriptId, passcode: "open sesame" });
    const { token } = json(locked);
    const browser = new Browser();
    const before = await browser.view(token);
    expect(before.body).not.toContain("SECRET");
    expect(json(before)).toMatchObject({ scope: "script", requiresPasscode: true, script: null, canComment: false });
    expect((await browser.enter(token, { ...GINA, passcode: "open sesame" })).statusCode).toBe(200);
    expect(json(await browser.view(token)).script.version.id).toBe(w.versionId);

    const gone = async () => {
      const answer = await browser.view(token);
      expect([answer.statusCode, json(answer)]).toMatchObject([200, { script: null, canComment: false, canDecide: false }]);
      expect(answer.body).not.toContain("SECRET");
      expect((await comment(browser, token, w.versionId)).statusCode).toBe(404);
    };
    await handle.db.update(scriptVersions).set({ isClientVisible: false }).where(eq(scriptVersions.id, w.versionId));
    await gone();
    await handle.db.update(scriptVersions).set(SHOWN).where(eq(scriptVersions.id, w.versionId));
    await handle.db.update(scripts).set({ archivedAt: new Date() }).where(eq(scripts.id, w.scriptId));
    await gone();
  });

  it("is no link any more once revoked, past its end, or when the script or its project is deleted", async () => {
    const project = randomUUID();
    await handle.db.insert(projects).values({ id: project, workspaceId: "a", name: "Ends", clientId: "client-a" });
    const w = await shown({ projectId: project });
    const { id, token } = await scriptLink(w.scriptId);
    const browser = new Browser();
    expect((await browser.enter(token, GINA)).statusCode).toBe(200);
    const answers = async () => [outcome(await browser.view(token)), outcome(await comment(browser, token, w.versionId))];
    const link = (set: Partial<typeof shareLinks.$inferInsert>) => handle.db.update(shareLinks).set(set).where(eq(shareLinks.id, id));
    await link({ expiresAt: new Date(0) });
    expect(await answers()).toEqual([[410, "SHARE_LINK_EXPIRED"], [410, "SHARE_LINK_EXPIRED"]]);
    await link({ expiresAt: null });
    const missing = [[404, "SHARE_LINK_NOT_FOUND"], [404, "SHARE_LINK_NOT_FOUND"]];
    await handle.db.update(scripts).set({ deletedAt: new Date() }).where(eq(scripts.id, w.scriptId));
    expect(await answers()).toEqual(missing);
    await handle.db.update(scripts).set({ deletedAt: null }).where(eq(scripts.id, w.scriptId));
    await handle.db.update(projects).set(DELETED).where(eq(projects.id, project));
    expect(await answers()).toEqual(missing);
    await handle.db.update(projects).set({ deletedAt: null, purgeAfter: null }).where(eq(projects.id, project));
    expect((await browser.view(token)).statusCode).toBe(200);
    expect((await as("pm", "DELETE", `/share-links/${id}`, { expectedRowVersion: 0 })).statusCode).toBe(200);
    expect(await answers()).toEqual(missing);
  });

  it("opens no other script and no video, and a video's or project's link opens no script", async () => {
    const [w, other] = [await shown(), await shown()];
    const links = {
      script: await scriptLink(w.scriptId, { canDownload: true }),
      video: await makeLink({ deliverableId: seen.deliverableId }),
      project: await makeLink({ scopeType: "project", deliverableId: null, projectId: "project-a" }),
    };
    const browser = new Browser();
    for (const { token } of Object.values(links)) expect((await browser.enter(token, GINA)).statusCode).toBe(200);
    const { token } = links.script;
    expect((await comment(browser, token, w.versionId)).statusCode).toBe(201);
    expect((await comment(browser, token, other.versionId)).statusCode).toBe(404);
    expect((await browser.comment(token, seen.versionId)).statusCode).toBe(404);
    for (const path of [`versions/${seen.versionId}/download`, `hls/${seen.versionId}/720p.m3u8`]) expect((await browser.send("GET", `${base(token)}/${path}`)).statusCode, path).not.toBe(200);
    for (const link of [links.video, links.project]) {
      expect((await comment(browser, link.token, w.versionId)).statusCode).toBe(404);
      const page = await browser.view(link.token);
      expect(json(page)).not.toHaveProperty("script");
      expect(page.body).not.toContain(w.versionId);
    }
  });

  it("takes a guest's comment by name, where the link allows one", async () => {
    const w = await shown();
    const { token } = await scriptLink(w.scriptId);
    const browser = new Browser();
    expect(outcome(await comment(browser, token, w.versionId))).toEqual([401, "GUEST_SESSION_REQUIRED"]);
    await browser.enter(token, GINA);
    const written = await comment(browser, token, w.versionId, said("Lovely", { blockId: "p2" }));
    expect(written.statusCode, written.body).toBe(201);
    expect(json(written).comment).toMatchObject({ plainText: "Lovely", blockId: "p2", author: { kind: "guest", name: "Gina" } });
    expect(await read("pm", w.versionId)).toMatchObject([{ body: "Lovely", visibility: "client", authorUserId: null, authorDisplayName: "Gina" }]);
    expect(outcome(await comment(browser, token, w.versionId, said("x", { blockId: "open" })))).toEqual([422, "BLOCK_NOT_FOUND"]);

    for (const over of [{ canComment: false }, { mode: "presentation" as const }]) {
      const quiet = await scriptLink(w.scriptId, over);
      await browser.enter(quiet.token, GINA);
      expect(outcome(await comment(browser, quiet.token, w.versionId))).toEqual([403, "link_permission"]);
    }
  });
});

describe("a guest decides on a script", () => {
  /** Gina with a seat, her address proved, in on a link to the script. */
  async function verified(over: Partial<typeof shareLinks.$inferInsert> = {}) {
    const w = await shown();
    const requestId = await openOnScript(w, "pm", { stage: "client", reviewers: [{ guestEmail: GINA.email }] });
    const link = await scriptLink(w.scriptId, { canApprove: true, ...over });
    const browser = new Browser();
    await browser.enter(link.token, GINA);
    expect((await browser.send("POST", `${base(link.token)}/verification`, {})).statusCode).toBe(202);
    expect((await browser.send("POST", `${base(link.token)}/verification/confirm`, { code: guestCodes.at(-1)!.code })).statusCode).toBe(200);
    return { ...w, requestId, link, browser };
  }
  const guestDecides = (browser: Browser, token: string, requestId: string, body: object = { decision: "approve" }) =>
    browser.send("POST", `${base(token)}/review-requests/${requestId}/decisions`, body, { "idempotency-key": randomUUID() });

  it.each([["approve", "approved"], ["request_changes", "changes_requested"]] as const)("%s, and sees the state of the version alone", async (decision, status) => {
    const s = await verified();
    const page = json(await s.browser.view(s.link.token));
    expect(page).toMatchObject({ canDecide: true, script: { version: { reviewStatus: "awaiting_review", openRequest: { id: s.requestId, versionId: s.versionId } } } });
    const decided = await guestDecides(s.browser, s.link.token, s.requestId, { decision, reason: "As agreed" });
    expect([decided.statusCode, json(decided)]).toEqual([201, { version: { id: s.versionId, reviewStatus: status } }]);
    expect((await scriptVersionRow(s.versionId)).reviewStatus).toBe(status);
    expect((await scriptRow(s.scriptId)).productionStatus).toBe(status === "approved" ? "approved" : "drafted");
    expect(await decisionsOf(s.requestId)).toEqual([expect.objectContaining({ decidedByKind: "guest" })]);
    expect(json(await s.browser.view(s.link.token)).script.version).toMatchObject({ reviewStatus: status, openRequest: null });
  });

  it("not by another script's link, one that may not approve, or before the address is proved", async () => {
    const s = await verified();
    const [other, quiet] = [await scriptLink((await shown()).scriptId, { canApprove: true }), await scriptLink(s.scriptId)];
    for (const { token } of [other, quiet]) await s.browser.enter(token, GINA);
    expect((await guestDecides(s.browser, other.token, s.requestId)).statusCode).toBe(404);
    expect(outcome(await guestDecides(s.browser, quiet.token, s.requestId))).toEqual([403, "link_permission"]);
    const unproved = new Browser();
    await unproved.enter(s.link.token, GINA);
    expect(outcome(await guestDecides(unproved, s.link.token, s.requestId))).toEqual([403, "email_unverified"]);
    await handle.db.update(scripts).set({ archivedAt: new Date() }).where(eq(scripts.id, s.scriptId));
    expect((await guestDecides(s.browser, s.link.token, s.requestId)).statusCode).toBe(404);
    expect((await requestRow(s.requestId)).status).toBe("open");
    expect(await decisionsOf(s.requestId)).toEqual([]);
  });
});
