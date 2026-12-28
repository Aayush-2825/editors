/**
 * What was sent straight from a route goes through the outbox (ROADMAP B4): the
 * event commits with the change, and who hears of it is decided when it is
 * delivered. Each kind is told with the words it had before.
 */
import { channelMembers, channels, comments, eq, generateId, messages, notifications, outboxEvents, projectMemberAssignments, rawAssignments, tasks, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eventRows, runEmail, runInbox } from "../test/consume.js";
import { FILE_A, handle, ownerPool, RAW_FOLDER_A } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { as, ids, json, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);
beforeEach(async () => void (await handle.db.delete(notifications).where(eq(notifications.workspaceId, "a"))));

const made = async (who: Who, url: string, payload: object) => {
  const response = await as(who, "POST", url, payload);
  expect(response.statusCode, response.body).toBe(201);
  return json(response);
};
/** Who was told, by name, and in what words. */
const toldOf = async (aggregateId: string) => {
  await runInbox(handle, [aggregateId]);
  const rows = await handle.db.select().from(notifications).where(eq(notifications.workspaceId, "a"));
  const name = (id: string) => Object.entries(ids).find(([, value]) => value === id)?.[0];
  return rows.map((row) => ({ to: name(row.userId), type: row.type, title: row.title, body: row.body, linkUrl: row.linkUrl })).sort((a, b) => (a.to! < b.to! ? -1 : 1));
};
const mailed = async (aggregateIds: string[]) => {
  const out: { to: string; subject: string }[] = [];
  await runEmail(handle, aggregateIds, async (mail) => {
    out.push({ to: mail.to, subject: mail.subject });
    return {};
  });
  return out;
};
const typesOf = async (aggregateId: string) => (await eventRows(handle, [aggregateId])).map((row) => row.type);

describe("a task", () => {
  const task = async (over: object = {}, who: Who = "pm") =>
    (await made(who, "/tasks", { projectId: "project-a", title: "Cut the teaser", assigneeId: ids.editor, ...over })).task.id as string;

  it("tells the one it was given to, by Inbox and mail", async () => {
    const id = await task({ description: "x".repeat(200) });
    expect((await eventRows(handle, [id])).map((row) => [row.type, row.payload])).toEqual([
      ["task.assigned", { taskId: id, projectId: "project-a", assigneeId: ids.editor }],
    ]);
    expect(await toldOf(id)).toEqual([
      { to: "editor", type: "task_assigned", title: 'pm assigned you "Cut the teaser"', body: "x".repeat(140), linkUrl: "/projects/project-a" },
    ]);
    expect(await mailed([id])).toEqual([{ to: "editor@starship.test", subject: 'pm assigned you "Cut the teaser"' }]);
  });

  it("tells nobody who took it themself, and nobody when it is nobody's", async () => {
    expect(await toldOf(await task({ assigneeId: ids.pm }))).toEqual([]);
    const free = await task({ assigneeId: undefined });
    expect(await typesOf(free)).toEqual([]);
  });

  it("tells nobody once it is another's, or gone", async () => {
    const [moved, gone] = [await task(), await task()];
    await handle.db.update(tasks).set({ assigneeId: ids.editor2 }).where(eq(tasks.id, moved));
    await handle.db.delete(tasks).where(eq(tasks.id, gone));
    expect(await toldOf(moved)).toEqual([]);
    expect(await toldOf(gone)).toEqual([]);
  });

  it("is not made when its event cannot be written", async () => {
    await ownerPool().query("ALTER TABLE outbox_events ADD CONSTRAINT no_assign CHECK (type <> 'task.assigned') NOT VALID");
    try {
      const response = await as("pm", "POST", "/tasks", { projectId: "project-a", title: "Never made", assigneeId: ids.editor });
      expect(response.statusCode).toBe(500);
      expect(await handle.db.select().from(tasks).where(eq(tasks.title, "Never made"))).toEqual([]);
    } finally {
      await ownerPool().query("ALTER TABLE outbox_events DROP CONSTRAINT no_assign");
    }
  });
});

describe("a comment on a version", () => {
  const say = async (versionId: string, who: Who, over: object = {}) =>
    (await made(who, `/videos/versions/${versionId}/comments`, { frame: null, body: "Trim the end", ...over })).comment.id as string;

  it("tells the uploader and whoever made the video, but not its author", async () => {
    const w = await world({ uploader: "editor" });
    expect(await toldOf(await say(w.versionId, "editor"))).toEqual([]);
    const id = await say(w.versionId, "client");
    const [event] = await eventRows(handle, [id]);
    expect(event).toMatchObject({ type: "comment.created", payload: { commentId: id, versionId: w.versionId, deliverableId: w.deliverableId, projectId: "project-a", audience: "client", parentId: null } });
    // Ids only: neither the words nor a name.
    expect(JSON.stringify(event!.payload)).not.toMatch(/Trim|@/);
    expect(await toldOf(id)).toEqual([
      { to: "editor", type: "video_comment", title: "client commented on Hero", body: "Trim the end", linkUrl: `/projects/project-a/videos/${w.versionId}` },
    ]);
  });

  it("tells nobody once it is deleted, or once they are off the project", async () => {
    const w = await world({ uploader: "editor2" });
    await handle.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.memberId, "m-editor2"));
    expect(await toldOf(await say(w.versionId, "pm"))).toEqual([]);
    const mine = await world();
    const id = await say(mine.versionId, "pm");
    await handle.db.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, id));
    expect(await toldOf(id)).toEqual([]);
  });

  it("mails once for what is said in ten minutes, and again after", async () => {
    const w = await world();
    const said = [await say(w.versionId, "pm"), await say(w.versionId, "pm"), await say(w.versionId, "pm2")];
    expect((await mailed(said)).map((mail) => mail.to)).toEqual(["editor@starship.test"]);
    const other = await world();
    expect(await mailed([await say(other.versionId, "pm")])).toHaveLength(1);
    await handle.pool.query("UPDATE email_deliveries SET created_at = now() - interval '11 minutes'");
    expect(await mailed([await say(w.versionId, "pm")])).toHaveLength(1);
  });
});

it("two mails of one conversation at once are one mail", async () => {
  const w = await world();
  const said = async (body: string) => (await made("pm", `/videos/versions/${w.versionId}/comments`, { frame: null, body })).comment.id as string;
  const [a, b] = [await said("One"), await said("Two")];
  const mails = await inOrder({ table: "workspace_members", id: "m-editor" }, () => mailed([a]), () => mailed([b]));
  expect(mails.flat()).toHaveLength(1);
});

describe("chat", () => {
  const channel = async (kind: "dm" | "project" | "workspace", members: Who[] = []) => {
    const id = generateId();
    await handle.db.insert(channels).values({ id, workspaceId: "a", kind, name: "cutting", projectId: kind === "project" ? "project-a" : null });
    if (members.length) await handle.db.insert(channelMembers).values(members.map((who) => ({ id: generateId(), workspaceId: "a", channelId: id, userId: ids[who]! })));
    return id;
  };
  const say = async (who: Who, channelId: string, body: string) => (await made(who, `/channels/${channelId}/messages`, { body })).message.id as string;

  it("a direct message tells the others in it", async () => {
    const dm = await channel("dm", ["pm", "editor"]);
    const id = await say("pm", dm, "Call me");
    expect(await typesOf(id)).toEqual(["chat.message_created"]);
    expect(await toldOf(id)).toEqual([{ to: "editor", type: "dm", title: "New message from pm", body: "Call me", linkUrl: `/chat?channelId=${dm}` }]);
    expect(await mailed([id, await say("pm", dm, "Now")])).toHaveLength(1);
  });

  it("a name in a channel tells that person, if they may open the channel then", async () => {
    const room = await channel("project");
    const id = await say("pm", room, "@editor and @writer, look");
    const [event] = await eventRows(handle, [id]);
    // Only who may open the room is named at all (P6-A); they are asked again when it is delivered.
    expect(event!.payload).toEqual({ messageId: id, channelId: room, mentionedUserIds: [ids.editor] });
    expect(await toldOf(id)).toEqual([{ to: "editor", type: "mention", title: "pm mentioned you in #cutting", body: "@editor and @writer, look", linkUrl: `/chat?channelId=${room}` }]);
  });

  it("writes no event for a message that is for nobody in particular, and tells nobody of one deleted", async () => {
    const room = await channel("workspace");
    expect(await typesOf(await say("pm", room, "Morning all"))).toEqual([]);
    const id = await say("pm", room, "@editor hello");
    await handle.db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, id));
    expect(await toldOf(id)).toEqual([]);
  });
});

describe("raw footage", () => {
  const give = async (change: { add?: string[]; remove?: string[] }, targets = [{ kind: "folder", id: RAW_FOLDER_A }, { kind: "file", id: FILE_A }]) => {
    const response = await as("pm", "PUT", "/projects/project-a/raw/assignments", { targets, ...change });
    expect(response.statusCode, response.body).toBeLessThan(300);
  };
  const events = async () => (await handle.db.select().from(outboxEvents).where(eq(outboxEvents.type, "raw.assigned"))).map((row) => row.payload);
  const reset = () => handle.db.delete(rawAssignments).where(eq(rawAssignments.projectId, "project-a"));
  beforeEach(async () => void (await reset()));

  it("tells each person what they were given, in the Inbox only", async () => {
    await give({ add: ["m-editor"] });
    expect(await events()).toEqual([{ projectId: "project-a", memberId: "m-editor", folderIds: [RAW_FOLDER_A], fileIds: [FILE_A] }]);
    const told = await toldOf("project-a");
    expect(told).toMatchObject([{ to: "editor", type: "raw_assigned", body: "1 folder and 1 file.", linkUrl: "/projects/project-a" }]);
    expect(told[0]!.title).toMatch(/^pm assigned you footage in /);
    expect(await mailed(["project-a"])).toEqual([]);
    // Given again, nothing is new.
    await give({ add: ["m-editor"] });
    expect(await events()).toHaveLength(1);
  });

  it("counts only what is still theirs, and is silent when nothing is", async () => {
    await give({ add: ["m-editor"] });
    await give({ remove: ["m-editor"] }, [{ kind: "file", id: FILE_A }]);
    expect((await toldOf("project-a")).map((row) => row.body)).toEqual(["1 folder."]);
    await handle.db.delete(notifications).where(eq(notifications.workspaceId, "a"));
    await give({ add: ["m-editor"] });
    await give({ remove: ["m-editor"] });
    expect(await toldOf("project-a")).toEqual([]);
  });
});

it("a member who left is told nothing", async () => {
  const w = await world({ uploader: "leaver" });
  const id = (await made("pm", `/videos/versions/${w.versionId}/comments`, { frame: null, body: "Bye" })).comment.id as string;
  await handle.db.delete(workspaceMembers).where(eq(workspaceMembers.id, "m-leaver"));
  expect(await toldOf(id)).toEqual([]);
});
