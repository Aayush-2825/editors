/**
 * B6h, Q7: a note moves between the team and the client. To the client it goes
 * with the replies chosen for it; back it goes only while no client or guest has
 * opened the version since it was written.
 */
import { and, auditLogs, comments, eq, generateId, inArray, sql, VERSION_OPENED_EVERY_SECONDS, versions, waitForLockWaits, workspaceMembers, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, inviteUser } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { as, HEADERS, ids, json, startReviewsHarness, stopHarness, versionRow, world, type Who } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

type Audience = "internal" | "client";
const codeOf = (response: { statusCode: number; body: string }) => [response.statusCode, (JSON.parse(response.body) as { code?: string }).code];

/** A note as if written a while ago, so that opening the version now is after it. */
async function note(versionId: string, audience: Audience, over: Partial<typeof comments.$inferInsert> = {}) {
  const id = generateId();
  await handle.db.insert(comments).values({
    id, workspaceId: "a", versionId, authorUserId: ids.pm, body: { type: "doc" }, plainText: `note ${id}`, audience, createdAt: new Date(Date.now() - 600_000), ...over,
  });
  return id;
}
const change = (id: string, audience: Audience, replyIds?: string[], who: Who = "pm") => as(who, "PATCH", `/comments/${id}/audience`, { audience, ...(replyIds ? { replyIds } : {}) });
const audiences = async (...of: string[]) => {
  const rows = await handle.db.select().from(comments).where(inArray(comments.id, of));
  return of.map((id) => rows.find((row) => row.id === id)!.audience);
};
const auditsOf = (id: string) => handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, "comment.audience_changed"), eq(auditLogs.targetId, id)));
const setOpened = (versionId: string, ageSeconds: number | null) =>
  handle.db.update(versions).set({ externalOpenedAt: ageSeconds === null ? null : sql`now() - ${ageSeconds} * interval '1 second'` }).where(eq(versions.id, versionId));
const openedAt = async (versionId: string) => (await versionRow(versionId)).externalOpenedAt;
const SEEN = [409, "COMMENT_SEEN"];

describe("a team note to the client", () => {
  it("goes with the replies that were chosen, and the client reads those alone", async () => {
    const { versionId } = await world();
    const top = await note(versionId, "internal");
    const [chosen, left] = [await note(versionId, "internal", { parentId: top }), await note(versionId, "internal", { parentId: top })];
    const response = await change(top, "client", [chosen]);
    expect(response.statusCode, response.body).toBe(200);
    expect(json(response)).toEqual({ comment: expect.objectContaining({ id: top, audience: "client", replyCount: 2 }) });
    expect(await audiences(top, chosen, left)).toEqual(["client", "client", "internal"]);
    expect(await auditsOf(top)).toMatchObject([{ actorUserId: ids.pm, targetType: "comment", metadata: { versionId, to: "client", commentIds: [top, chosen] } }]);

    const seen = await as("client", "GET", `/videos/versions/${versionId}/comments`);
    expect(json(seen).comments.map((row: { id: string; replyCount: number }) => [row.id, row.replyCount]).sort()).toEqual([[top, 1], [chosen, 0]].sort());
    expect(seen.body).not.toContain(left);
  });

  it("keeps every reply back when none was named, and takes them one by one after", async () => {
    const { versionId } = await world();
    const top = await note(versionId, "internal");
    const reply = await note(versionId, "internal", { parentId: top });
    expect(codeOf(await change(reply, "client"))).toEqual([409, "THREAD_INTERNAL"]);
    expect((await change(top, "client", undefined, "owner")).statusCode).toBe(200);
    expect(await audiences(top, reply)).toEqual(["client", "internal"]);
    expect((await change(reply, "client")).statusCode).toBe(200);
    expect(await audiences(top, reply)).toEqual(["client", "client"]);
  });

  it("refuses a reply of another note, a deleted one, or naming them on the way back", async () => {
    const { versionId } = await world();
    const [top, other] = [await note(versionId, "internal"), await note(versionId, "internal")];
    const [foreign, deleted, own] = [
      await note(versionId, "internal", { parentId: other }), await note(versionId, "internal", { parentId: top, deletedAt: new Date() }), await note(versionId, "internal", { parentId: top }),
    ];
    for (const named of [[foreign], [deleted], [own, foreign], [other], ["comment-b-internal"]]) {
      expect(codeOf(await change(top, "client", named))).toEqual([404, "COMMENT_NOT_FOUND"]);
    }
    expect(codeOf(await change(top, "internal", [own]))).toEqual([400, "VALIDATION_ERROR"]);
    expect(await audiences(top, other, foreign, deleted, own)).toEqual(Array(5).fill("internal"));
    expect(await auditsOf(top)).toEqual([]);
  });

  it("changing nothing writes nothing", async () => {
    const { versionId } = await world();
    const top = await note(versionId, "client");
    const before = await handle.db.select().from(comments).where(eq(comments.id, top));
    await setOpened(versionId, 0);
    expect((await change(top, "client")).statusCode).toBe(200);
    expect(await handle.db.select().from(comments).where(eq(comments.id, top))).toEqual(before);
    expect(await auditsOf(top)).toEqual([]);
  });
});

describe("a client note back to the team", () => {
  it("takes every reply with it while nobody outside opened the version", async () => {
    const { versionId } = await world();
    const top = await note(versionId, "client");
    const [reply, internal, deleted] = [
      await note(versionId, "client", { parentId: top }), await note(versionId, "internal", { parentId: top }), await note(versionId, "client", { parentId: top, deletedAt: new Date() }),
    ];
    // Opened, but before the note was written.
    await setOpened(versionId, 1200);
    expect((await change(top, "internal")).statusCode).toBe(200);
    expect(await audiences(top, reply, internal, deleted)).toEqual(Array(4).fill("internal"));
    const [row] = await auditsOf(top);
    expect(row!.metadata).toMatchObject({ to: "internal" });
    expect([...(row!.metadata as { commentIds: string[] }).commentIds].sort()).toEqual([top, reply, deleted].sort());
    expect(json(await as("client", "GET", `/videos/versions/${versionId}/comments`)).comments).toEqual([]);
  });

  it("one reply can go back alone", async () => {
    const { versionId } = await world();
    const top = await note(versionId, "client");
    const reply = await note(versionId, "client", { parentId: top });
    expect((await change(reply, "internal")).statusCode).toBe(200);
    expect(await audiences(top, reply)).toEqual(["client", "internal"]);
  });

  type Outside = { versionId: string; token: string };
  const routes: [string, (w: Outside) => PromiseLike<{ statusCode: number }>][] = [
    ["a client opened the version", (w) => as("client", "GET", `/videos/versions/${w.versionId}`)],
    ["a client read its comments", (w) => as("client", "GET", `/videos/versions/${w.versionId}/comments`)],
    ["a client commented on it", (w) => as("client", "POST", `/videos/versions/${w.versionId}/comments`, { body: "Hm", frame: 0 })],
    ["a guest opened the link", (w) => new Browser().view(w.token)],
    ["a guest commented on it", async (w) => {
      const browser = new Browser();
      await browser.enter(w.token, { name: "Gina", email: "gina@client.test" });
      return browser.comment(w.token, w.versionId, "Hm");
    }],
  ];
  it.each(routes)("is refused once %s, with a reason, and changes nothing", async (_what, opening) => {
    const w = await world();
    const { token } = await makeLink({ deliverableId: w.deliverableId });
    const top = await note(w.versionId, "client");
    const { rowVersion, updatedAt } = await versionRow(w.versionId);
    expect((await opening({ ...w, token })).statusCode).toBeLessThan(300);
    // Opening is no change of the version: whoever holds a copy of it still may save.
    expect(await versionRow(w.versionId)).toMatchObject({ externalOpenedAt: expect.any(Date), rowVersion, updatedAt });
    const refused = await change(top, "internal");
    expect([...codeOf(refused), json(refused).message]).toEqual([...SEEN, "A client or guest has opened this version since the note was written."]);
    expect([await audiences(top), await auditsOf(top)]).toEqual([["client"], []]);
  });

  it.each<[string, (w: Outside) => PromiseLike<unknown>]>([
    ["the studio reading it", async (w) => (await as("pm", "GET", `/videos/versions/${w.versionId}`), as("editor", "GET", `/videos/versions/${w.versionId}/comments`))],
    ["a client who may not", (w) => as("client2", "GET", `/videos/versions/${w.versionId}`)],
    ["a link asking for its passcode", async (w) => new Browser().view((await makeLink({ deliverableId: (await versionRow(w.versionId)).deliverableId, passcodeHash: "x", passcodeAlgo: "argon2id" })).token)],
    ["lists of the portal", async (w) => (await as("client", "GET", "/portal"), await as("client", "GET", "/projects/project-a/videos"), as("client", "GET", `/search?q=${w.versionId}`))],
  ])("%s is not opening it", async (_what, look) => {
    const w = await world();
    await look({ ...w, token: "" });
    expect(await openedAt(w.versionId)).toBeNull();
  });

  it("counts an opening a moment before the note, as its reading may have come after", async () => {
    const { versionId } = await world();
    const top = await note(versionId, "client", { createdAt: new Date(Date.now() - 100_000) });
    await setOpened(versionId, 125);
    expect(codeOf(await change(top, "internal"))).toEqual(SEEN);
    await setOpened(versionId, 135);
    expect((await change(top, "internal")).statusCode).toBe(200);
  });

  it("writes an opening down again after a quarter of a minute, not before", async () => {
    const { versionId } = await world();
    const open = () => as("client", "GET", `/videos/versions/${versionId}/comments`);
    await setOpened(versionId, VERSION_OPENED_EVERY_SECONDS - 5);
    const before = await openedAt(versionId);
    await open();
    expect(await openedAt(versionId)).toEqual(before);
    await setOpened(versionId, VERSION_OPENED_EVERY_SECONDS + 1);
    const older = await openedAt(versionId);
    await open();
    expect(+(await openedAt(versionId))!).toBeGreaterThan(+older!);
  });

  it("what a client or guest wrote stays theirs, though nothing says they opened it", async () => {
    const { versionId, deliverableId } = await world();
    const { token } = await makeLink({ deliverableId });
    const browser = new Browser();
    await browser.enter(token, { name: "Gina", email: "gina@client.test" });
    const byGuest = json(await browser.comment(token, versionId, "Louder")).comment.id as string;
    const byClient = await note(versionId, "client", { authorUserId: ids.client });
    const answered = await note(versionId, "client");
    await note(versionId, "client", { parentId: answered, authorUserId: ids.client });
    await setOpened(versionId, null);
    for (const id of [byGuest, byClient, answered]) expect(codeOf(await change(id, "internal"))).toEqual(SEEN);
  });
});

describe("what someone wrote who has left since", () => {
  /** Joins, writes in the thread, and is removed by the owner. */
  async function left(role: "client_reviewer" | "editor", versionId: string, parentId: string) {
    const { userId } = await inviteUser({ email: `${generateId()}@starship.test`, name: "Leaver", headers: HEADERS });
    const memberId = generateId();
    await handle.db.insert(workspaceMembers).values({ id: memberId, workspaceId: "a", userId, role, clientId: role === "client_reviewer" ? "client-a" : null });
    const id = await note(versionId, "client", { parentId, authorUserId: userId });
    const removed = await as("owner", "DELETE", `/members/${memberId}`);
    expect(removed.statusCode, removed.body).toBe(200);
    return id;
  }

  it("a removed client's note stays theirs, alone or in the thread", async () => {
    const { versionId } = await world();
    const top = await note(versionId, "client");
    const reply = await left("client_reviewer", versionId, top);
    expect(codeOf(await change(reply, "internal"))).toEqual(SEEN);
    expect(codeOf(await change(top, "internal"))).toEqual(SEEN);
    expect(await audiences(top, reply)).toEqual(["client", "client"]);
  });

  it("a removed editor's goes back with the thread", async () => {
    const { versionId } = await world();
    const top = await note(versionId, "client");
    const reply = await left("editor", versionId, top);
    expect((await change(top, "internal")).statusCode).toBe(200);
    expect(await audiences(top, reply)).toEqual(["internal", "internal"]);
  });
});

describe("a member whose role changes while they are being removed", () => {
  it("is recorded with the role they had when they left", async () => {
    const { versionId } = await world();
    const { userId } = await inviteUser({ email: `${generateId()}@starship.test`, name: "Mover", headers: HEADERS });
    const memberId = generateId();
    await handle.db.insert(workspaceMembers).values({ id: memberId, workspaceId: "a", userId, role: "editor" });
    const written = await note(versionId, "client", { authorUserId: userId });
    const roleChange = await handle.pool.connect();
    try {
      await roleChange.query("BEGIN");
      await roleChange.query("UPDATE workspace_members SET role = 'client_reviewer', client_id = 'client-a' WHERE id = $1", [memberId]);
      const removed = Promise.resolve(as("owner", "DELETE", `/members/${memberId}`));
      await waitForLockWaits(handle.pool, 1);
      await roleChange.query("COMMIT");
      expect((await removed).statusCode).toBe(200);
    } finally {
      await roleChange.query("ROLLBACK");
      roleChange.release();
    }
    expect(codeOf(await change(written, "internal"))).toEqual(SEEN);
  });
});

describe("who may", () => {
  it("is an owner or PM, in a workspace that can be written, for a live note on a version", async () => {
    const { versionId, taskId } = await world();
    const [internal, client, gone] = [await note(versionId, "internal"), await note(versionId, "client"), await note(versionId, "client", { deletedAt: new Date() })];
    for (const [who, id, status] of [
      ["editor", internal, 403], ["editor", client, 403], ["writer", client, 404], ["editor2", client, 404],
      ["client", client, 403], ["client", internal, 404], ["client2", client, 404],
    ] as const) {
      expect((await change(id, id === internal ? "client" : "internal", undefined, who)).statusCode, `${who} ${id === internal}`).toBe(status);
    }
    const deleted = await change(gone, "internal");
    expect([deleted.statusCode, json(deleted).reason]).toEqual([403, "state"]);
    expect((await change("comment-b-client", "internal")).statusCode).toBe(404);
    const onTask = await note(versionId, "internal", { versionId: null, taskId });
    expect((await change(onTask, "client")).statusCode).toBe(403);
    expect((await app.inject({ method: "PATCH", url: `/api/v1/workspace/comments/${client}/audience`, headers: HEADERS, payload: { audience: "internal" } })).statusCode).toBe(401);
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      const refused = await change(client, "internal");
      expect([refused.statusCode, json(refused).reason]).toEqual([403, "read_only"]);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
    expect(await audiences(internal, client, onTask)).toEqual(["internal", "client", "internal"]);
  });
});

describe("two at once", () => {
  const thread = async (audience: Audience) => {
    const w = await world();
    const top = await note(w.versionId, audience);
    const reply = (who: Who) => () => as(who, "POST", `/videos/versions/${w.versionId}/comments`, { body: "Reply", frame: 0, parentId: top });
    const repliesOf = async () => (await handle.db.select().from(comments).where(eq(comments.parentId, top))).map((row) => row.audience);
    return { ...w, top, reply, repliesOf, held: { table: "comments", id: top } as const };
  };

  it("a reply, then its thread goes back to the team: the reply goes with it", async () => {
    const t = await thread("client");
    const [replied, changed] = await inOrder(t.held, t.reply("editor"), () => change(t.top, "internal"));
    expect([replied.statusCode, changed.statusCode], changed.body).toEqual([201, 200]);
    expect([await audiences(t.top), await t.repliesOf()]).toEqual([["internal"], ["internal"]]);
  });
  it("the thread goes back to the team, then a reply: it is the team's", async () => {
    const t = await thread("client");
    const [changed, replied] = await inOrder(t.held, () => change(t.top, "internal"), t.reply("editor"));
    expect([changed.statusCode, replied.statusCode], replied.body).toEqual([200, 201]);
    expect(await t.repliesOf()).toEqual(["internal"]);
  });
  it("the thread goes back to the team, then a client replies: they cannot find it", async () => {
    const t = await thread("client");
    const [changed, replied] = await inOrder(t.held, () => change(t.top, "internal"), t.reply("client"));
    expect([changed.statusCode, codeOf(replied)]).toEqual([200, [404, "COMMENT_NOT_FOUND"]]);
    expect(await t.repliesOf()).toEqual([]);
  });
  it("a client replies, then the thread cannot go back", async () => {
    const t = await thread("client");
    const [replied, changed] = await inOrder(t.held, t.reply("client"), () => change(t.top, "internal"));
    expect([replied.statusCode, codeOf(changed)], replied.body).toEqual([201, SEEN]);
    expect([await audiences(t.top), await t.repliesOf()]).toEqual([["client"], ["client"]]);
  });

  const opening = async () => {
    const t = await thread("client");
    return { ...t, held: { table: "versions", id: t.versionId } as const, read: () => as("client", "GET", `/videos/versions/${t.versionId}/comments`), back: () => change(t.top, "internal") };
  };
  it("a client opens the version, then the note cannot go back", async () => {
    const t = await opening();
    const [read, changed] = await inOrder(t.held, t.read, t.back);
    expect([json(read).comments.length, codeOf(changed)]).toEqual([1, SEEN]);
  });
  it("the note goes back, then a client opens the version: it is not there", async () => {
    const t = await opening();
    const [changed, read] = await inOrder(t.held, t.back, t.read);
    expect([changed.statusCode, json(read).comments]).toEqual([200, []]);
  });
});
