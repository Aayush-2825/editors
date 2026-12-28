/**
 * The message log and the client's channel (CONVERSATIONS-PLAN §2B to §5B): who reads what,
 * one answer for unknown and unseen, and a send against a removal in both orders.
 */
import { channels, eq, generateId, messages, versions, waitForLockWaits, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

type Shown = { id: string; seq: number; author: unknown; references?: unknown };
const room = {} as Record<"all" | "team" | "client" | "dm" | "foreign", string>;
let video: Awaited<ReturnType<typeof world>>;

const made = async (who: Who, url: string, payload: object, status = 201) => {
  const response = await as(who, "POST", url, payload);
  expect(response.statusCode, response.body).toBe(status);
  return json(response);
};
const say = (who: Who, channelId: string, body: string, over: object = {}) =>
  made(who, `${who.startsWith("client") ? "/portal" : ""}/channels/${channelId}/messages`, { body, ...over }).then((answer) => answer.message as Shown);
const status = async (who: Who, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) => (await as(who, method, url, payload)).statusCode;
const answer = async (who: Who, url: string, payload: object) => {
  const response = await as(who, "POST", url, payload);
  return `${response.statusCode} ${response.body}`;
};
const page = async (who: Who, channelId: string, query = "") => {
  const response = await as(who, "GET", `${who.startsWith("client") ? "/portal" : ""}/channels/${channelId}/messages${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return { body: response.body, messages: json(response).messages as Shown[] };
};
const newRoom = async (payload: object) => (await made("pm", "/channels", payload)).channel.id as string;

beforeAll(async () => {
  await startReviewsHarness();
  room.all = await newRoom({ kind: "workspace", name: "everyone" });
  room.team = await newRoom({ kind: "project", name: "cutting-room", projectId: "project-a" });
  room.client = await newRoom({ kind: "client", name: "with-client", projectId: "project-a" });
  room.dm = (await made("pm", "/dms", { recipientUserId: ids.owner })).channel.id as string;
  room.foreign = generateId();
  await handle.db.insert(channels).values({ id: room.foreign, workspaceId: "b", kind: "workspace", name: "theirs" });
  video = await world();
}, 90_000);
afterAll(stopHarness);

describe("what a client reads", () => {
  it("is their channel and nothing of the team's", async () => {
    await say("pm", room.team, "Internal: the client is late");
    const listed = await as("client", "GET", "/portal/channels");
    expect(listed.statusCode).toBe(200);
    expect(json(listed).channels.map((one: { id: string }) => one.id)).toEqual([room.client]);
    for (const hidden of [room.all, room.team, room.dm, room.foreign, "no-such-channel"]) {
      expect(await status("client", "GET", `/portal/channels/${hidden}/messages`), hidden).toBe(404);
      expect(await status("client", "POST", `/portal/channels/${hidden}/messages`, { body: "hi" }), hidden).toBe(404);
      expect(await status("client", "GET", `/portal/channels/${hidden}/mention-candidates`), hidden).toBe(404);
      expect(await status("client", "POST", `/portal/channels/${hidden}/read`), hidden).toBe(404);
    }
    // The team's routes are not theirs, even for their own channel.
    expect(await status("client", "GET", `/channels/${room.client}/messages`)).toBe(403);
    expect(await status("client", "GET", "/channels")).toBe(403);
    // Another contact of the same client, without the project, has no channel.
    expect(json(await as("client2", "GET", "/portal/channels")).channels).toEqual([]);
    expect(await status("client2", "GET", `/portal/channels/${room.client}/messages`)).toBe(404);
  });

  it("names the team without an id or an address, and a deleted message without its words", async () => {
    const id = (await say("pm", room.client, "Here is the first cut")).id as string;
    const read = await page("client", room.client);
    const shown = read.messages.find((one) => one.id === id)!;
    expect(shown.author).toEqual({ name: "pm", kind: "team", isMine: false });
    expect(Object.keys(shown).sort()).toEqual(["author", "body", "channelId", "createdAt", "deleted", "editedAt", "id", "mentions", "reactions", "references", "replyCount", "seq", "threadParentId"]);
    expect(read.body).not.toContain(ids.pm);
    expect(read.body).not.toContain("@starship.test");
    expect(read.body).not.toContain("Internal:");
    expect(await status("pm", "DELETE", `/messages/${id}`)).toBe(200);
    const after = await page("client", room.client, `?after=${shown.seq - 1}`);
    expect(after.messages.find((one) => one.id === id)).toMatchObject({ deleted: true, body: null, mentions: [], references: [] });
    expect(after.body).not.toContain("first cut");
  });

  it("shows a video only while it is shown to them", async () => {
    const ref = { kind: "deliverable", id: video.deliverableId, versionId: video.versionId, frame: 24 };
    const id = (await say("pm", room.client, "This one", { references: [ref] })).id as string;
    const of = async () => (await page("client", room.client)).messages.find((one) => one.id === id)!.references;
    expect(await of()).toEqual([{ available: true, kind: "deliverable", id: video.deliverableId, name: "Hero", versionId: video.versionId, versionNumber: 1, frame: 24 }]);
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, video.versionId));
    expect(await of()).toEqual([{ available: false }]);
    await handle.db.update(versions).set({ isClientVisible: true }).where(eq(versions.id, video.versionId));
  });

  it("takes no task into the client's channel, and answers one that is not there the same", async () => {
    const real = await answer("pm", `/channels/${room.client}/messages`, { body: "x", references: [{ kind: "task", id: video.taskId }] });
    const none = await answer("pm", `/channels/${room.client}/messages`, { body: "x", references: [{ kind: "task", id: "no-such-task" }] });
    expect(real).toMatch(/^422 .*REFERENCE_NOT_VISIBLE/);
    expect(none).toBe(real);
  });
});

describe("who the team's channels are for", () => {
  it("hides a project's channels from staff who are not on it, and another workspace's from everyone", async () => {
    for (const channelId of [room.team, room.client, room.dm, room.foreign]) {
      expect(await status("editor2", "GET", `/channels/${channelId}/messages`), channelId).toBe(404);
      expect(await status("editor2", "POST", `/channels/${channelId}/messages`, { body: "hi" }), channelId).toBe(404);
    }
    for (const [method, url, payload] of [
      ["GET", `/channels/${room.foreign}/messages`, undefined],
      ["POST", `/channels/${room.foreign}/messages`, { body: "hi" }],
      ["POST", `/channels/${room.foreign}/read`, undefined],
      ["PATCH", `/channels/${room.foreign}`, { name: "mine" }],
      ["POST", `/channels/${room.foreign}/archive`, undefined],
    ] as const) expect(await status("owner", method, url, payload), url).toBe(404);
    expect(await status("editor", "GET", `/channels/${room.team}/messages`)).toBe(200);
  });

  it("judges a reference for each reader", async () => {
    const ref = { kind: "task", id: video.taskId };
    const unseen = await answer("editor2", `/channels/${room.all}/messages`, { body: "x", references: [ref] });
    expect(unseen).toMatch(/^422 .*REFERENCE_NOT_VISIBLE/);
    expect(await answer("editor2", `/channels/${room.all}/messages`, { body: "x", references: [{ kind: "task", id: "no-such-task" }] })).toBe(unseen);
    const id = (await say("pm", room.all, "Look", { references: [ref] })).id as string;
    const of = async (who: Who) => (await page(who, room.all)).messages.find((one) => one.id === id)!.references;
    expect(await of("editor")).toEqual([{ available: true, ...ref }]);
    expect(await of("editor2")).toEqual([{ available: false }]);
  });

  it("shows no address and nothing typed as an attachment", async () => {
    expect(await status("pm", "POST", `/channels/${room.all}/messages`, { body: "x", attachments: [{ kind: "link", title: "Bank", url: "https://example.test" }] })).toBe(400);
  });
});

describe("mentions", () => {
  it("answer an unseen person as an unknown one", async () => {
    const send = (who: Who, url: string, userId: string) => answer(who, url, { body: "hello", mentions: [userId] });
    const unknown = await send("pm", `/channels/${room.team}/messages`, "no-such-user");
    expect(unknown).toMatch(/^422 .*MENTION_NOT_VISIBLE/);
    expect(await send("pm", `/channels/${room.team}/messages`, ids.editor2)).toBe(unknown);
    expect(await send("pm", `/channels/${room.team}/messages`, ids.client)).toBe(unknown);
    // A client cannot find out who is on the team.
    const asked = await send("client", `/portal/channels/${room.client}/messages`, "no-such-user");
    expect(asked).toBe(unknown);
    for (const who of ["editor", "editor2", "writer"] as const) expect(await send("client", `/portal/channels/${room.client}/messages`, ids[who]), who).toBe(asked);
  });

  it("offer names only, and a client only the team who have written to them", async () => {
    const offered = async (who: Who, url: string) => {
      const response = await as(who, "GET", url);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).not.toContain("@starship.test");
      return json(response).candidates as { name: string; role?: string }[];
    };
    const names = async () => (await offered("client", `/portal/channels/${room.client}/mention-candidates`)).map((one) => one.name);
    expect(await names()).not.toContain("editor");
    expect(await names()).toEqual(expect.arrayContaining(["pm", "pm2", "owner2"]));
    await say("editor", room.client, "Hello, I am cutting it");
    expect(await names()).toContain("editor");
    expect((await offered("client", `/portal/channels/${room.client}/mention-candidates`)).every((one) => one.role === undefined)).toBe(true);
    expect((await offered("pm", `/channels/${room.team}/mention-candidates`)).map((one) => one.name)).not.toContain("editor2");
  });
});

describe("the log", () => {
  it("writes one message for one clientMessageId", async () => {
    const first = await say("pm", room.all, "once", { clientMessageId: "c-1" });
    const again = await made("pm", `/channels/${room.all}/messages`, { body: "once", clientMessageId: "c-1" }, 200);
    expect(again.message.id).toBe(first.id);
    expect(await handle.db.select({ id: messages.id }).from(messages).where(eq(messages.clientMessageId, "c-1"))).toHaveLength(1);
  });

  it("numbers fifty sends at once with no gap, and stops one person at twenty", async () => {
    const channelId = await newRoom({ kind: "workspace", name: "busy" });
    const sends = Array.from({ length: 30 }, (_, at) => (["pm", at % 3 === 0 ? "owner" : at % 3 === 1 ? "editor" : "pm"] as const).map((who, one) => ({ who, body: `${who} ${at}.${one}` })))
      .flat()
      .filter((send, at, all) => all.slice(0, at).filter((one) => one.who === send.who).length < (send.who === "pm" ? 30 : 10));
    // Ten at once, the pool's size: every connection contends for the channel, and none waits its
    // five seconds for a connection however slow the machine is.
    const codes: number[] = [];
    await Promise.all(
      Array.from({ length: 10 }, async () => {
        for (let send = sends.shift(); send; send = sends.shift()) codes.push(await status(send.who, "POST", `/channels/${channelId}/messages`, { body: send.body }));
      }),
    );
    expect(codes.filter((code) => code === 201)).toHaveLength(40);
    expect(codes.filter((code) => code === 429)).toHaveLength(10);
    const rows = await handle.db.select({ seq: messages.seq }).from(messages).where(eq(messages.channelId, channelId));
    expect(rows.map((row) => row.seq).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, at) => at + 1));
  });

  it("never moves a read mark back, and counts what others wrote past it", async () => {
    const channelId = await newRoom({ kind: "workspace", name: "marks" });
    for (const body of ["a", "b", "c"]) await say("pm", channelId, body);
    const unread = async () => (json(await as("owner", "GET", "/channels")).channels as { id: string; unreadCount: number; lastReadSeq: number }[]).find((one) => one.id === channelId)!;
    expect(await unread()).toMatchObject({ unreadCount: 3, lastReadSeq: 0 });
    expect((await made("owner", `/channels/${channelId}/read`, { seq: 2 }, 200)).lastReadSeq).toBe(2);
    expect((await made("owner", `/channels/${channelId}/read`, { seq: 1 }, 200)).lastReadSeq).toBe(2);
    expect(await unread()).toMatchObject({ unreadCount: 1, lastReadSeq: 2 });
    expect((await made("owner", `/channels/${channelId}/read`, { seq: 900 }, 200)).lastReadSeq).toBe(3);
  });

  it("lets an author change their words, in a client channel for 15 minutes", async () => {
    const id = (await say("pm", room.client, "Typo")).id as string;
    expect(await status("owner", "PATCH", `/messages/${id}`, { body: "Mine now" })).toBe(403);
    expect(await status("client", "PATCH", `/portal/messages/${id}`, { body: "Mine now" })).toBe(403);
    expect(await status("pm", "PATCH", `/messages/${id}`, { body: "Fixed" })).toBe(200);
    await handle.db.update(messages).set({ createdAt: new Date(Date.now() - 16 * 60_000) }).where(eq(messages.id, id));
    expect(await status("pm", "PATCH", `/messages/${id}`, { body: "Too late" })).toBe(409);
  });

  it("opens an archived client channel again, with its history, when one is made for the project", async () => {
    const id = (await say("pm", room.client, "Before the archive")).id as string;
    expect(await status("pm", "POST", `/channels/${room.client}/archive`)).toBe(200);
    expect(json(await as("client", "GET", "/portal/channels")).channels).toEqual([]);
    expect(await status("editor", "POST", "/channels", { kind: "client", name: "again", projectId: "project-a" })).toBe(403);
    const reopened = await made("pm", "/channels", { kind: "client", name: "again", projectId: "project-a" }, 200);
    expect(reopened.channel).toMatchObject({ id: room.client, isArchived: false, name: "with-client" });
    expect((await page("client", room.client)).messages.map((one) => one.id)).toContain(id);
  });

  it("does not call a client's colleague who has left one of the team", async () => {
    const id = (await say("client", room.client, "From a colleague")).id as string;
    await handle.db.update(messages).set({ authorUserId: ids.writer }).where(eq(messages.id, id));
    await handle.db.delete(workspaceMembers).where(eq(workspaceMembers.userId, ids.writer));
    const shown = (await page("client", room.client)).messages.find((one) => one.id === id)!;
    expect(shown.author).toEqual({ name: "writer", kind: "former", isMine: false });
  });

  it("has one client channel for a project", async () => {
    expect(await status("pm", "POST", "/channels", { kind: "client", name: "second", projectId: "project-a" })).toBe(409);
    expect(await status("editor", "POST", "/channels", { kind: "client", name: "mine", projectId: "project-a" })).toBe(403);
  });
});

describe("a send against a removal from the project (§5B)", () => {
  const assign = async (assigned: boolean) => {
    const response = await as("pm", "PUT", "/projects/project-a/member-assignments", { memberId: "m-editor2", assigned });
    expect(response.statusCode, response.body).toBe(200);
  };
  /** Starts the send, holds it on `row`, takes the sender off the project, lets it go. */
  async function duringSend(table: "channels" | "users", id: string, body: string) {
    await assign(true);
    const held = await handle.pool.connect();
    try {
      await held.query("BEGIN");
      await held.query(`SELECT id FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
      const sending = as("editor2", "POST", `/channels/${room.team}/messages`, { body });
      const sent = Promise.resolve(sending);
      await waitForLockWaits(handle.pool, 1);
      await assign(false);
      await held.query("COMMIT");
      return (await sent).statusCode;
    } finally {
      await held.query("ROLLBACK");
      held.release();
    }
  }
  const written = async (body: string) => (await handle.db.select({ id: messages.id }).from(messages).where(eq(messages.body, body))).length;

  it("writes nothing when the removal commits before the send has judged its author", async () => {
    expect(await duringSend("channels", room.team, "after the removal")).toBe(404);
    expect(await written("after the removal")).toBe(0);
  });

  it("keeps a message whose author was judged first", async () => {
    // Held on the author's row, which the insert needs: the judgement is behind it.
    expect(await duringSend("users", ids.editor2, "before the removal")).toBe(201);
    expect(await written("before the removal")).toBe(1);
    expect(await status("editor2", "GET", `/channels/${room.team}/messages`)).toBe(404);
  });
});
