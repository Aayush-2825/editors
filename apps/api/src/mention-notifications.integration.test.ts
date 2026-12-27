/**
 * Who hears of a mention (CONVERSATIONS-PLAN §6): the people named who may still read the
 * comment when the consumer runs, in the Inbox at once and by mail if it is still unread.
 */
import { MENTION_EMAIL_DELAY_MS, destinationsFor, EMAIL_QUEUE } from "@repo/events";
import { consumeEmail, consumeInbox, type OutgoingEmail } from "@repo/events/consumers";
import { comments, eq, generateId, notificationPreferences, notifications, scriptMembers, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { consumerEventOf, eventRows, inboxOf, runInbox } from "../test/consume.js";
import { handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";
import { scriptWorld } from "../test/script-reviews.js";

beforeAll(startReviewsHarness, 120_000);
afterAll(stopHarness);
beforeEach(async () => {
  await handle.db.delete(notifications).where(eq(notifications.workspaceId, "a"));
  await handle.db.delete(notificationPreferences).where(eq(notificationPreferences.workspaceId, "a"));
});

async function say(who: Who, url: string, payload: object) {
  const response = await as(who, "POST", url, payload);
  expect(response.statusCode, response.body).toBe(201);
  return json(response).comment.id as string;
}
async function onVideo(mentions: Who[], over: { who?: Who; visibility?: "internal" | "client"; body?: string } = {}) {
  const set = await world();
  const who = over.who ?? "pm";
  const id = await say(who, `/videos/versions/${set.versionId}/comments`, {
    frame: null,
    body: over.body ?? "Have a look",
    mentions: mentions.map((one) => ids[one]),
    ...(over.visibility ? { visibility: over.visibility } : {}),
  });
  return { ...set, id };
}

/** Sends what the email queue would, and says to whom. */
async function mailsOf(commentId: string, now?: Date) {
  const sent: OutgoingEmail[] = [];
  for (const row of await eventRows(handle, [commentId])) {
    if (!destinationsFor(row.type as never).some((one) => one.queue === EMAIL_QUEUE)) continue;
    await consumeEmail({ db: handle.db, now: now ? () => now : undefined, deliver: async (mail) => (sent.push(mail), {}) }, consumerEventOf(row));
  }
  return sent;
}
const toldOf = async (who: Who, type: "mention" | "video_comment" = "mention") => (await inboxOf(handle, ids[who]!, type)).map((row) => row.title);

describe("a mention", () => {
  it("is an item at once for each person named, and never for its author", async () => {
    const { id, versionId } = await onVideo(["pm", "owner"], { who: "owner" });
    await runInbox(handle, [id]);
    expect(await toldOf("pm")).toEqual(["Maya Okafor mentioned you on Hero"]);
    expect(await toldOf("owner")).toEqual([]);
    const [item] = await inboxOf(handle, ids.pm!, "mention");
    expect(item).toMatchObject({ body: "Have a look", linkUrl: `/projects/project-a/videos/${versionId}`, targetType: "comment", targetId: id });
    const tab = json(await as("pm", "GET", "/inbox?tab=mentions")).items as { id: string }[];
    expect(tab.map((one) => one.id)).toEqual([item!.id]);
  });

  it("leaves the person out of the grouped item and its mail, and tells the others as before", async () => {
    // The editor uploaded the video, so would hear of any comment on it.
    const { id } = await onVideo(["editor"]);
    await runInbox(handle, [id]);
    expect(await toldOf("editor")).toEqual(["pm mentioned you on Hero"]);
    expect(await toldOf("editor", "video_comment")).toEqual([]);
    expect((await mailsOf(id)).map((mail) => [mail.userId, mail.notificationType])).toEqual([[ids.editor, "mention"]]);
  });

  it("is mailed ten minutes later, and not if it was read", async () => {
    expect(destinationsFor("comment.mentioned").find((one) => one.queue === EMAIL_QUEUE)?.delayMs).toBe(MENTION_EMAIL_DELAY_MS);
    expect(MENTION_EMAIL_DELAY_MS).toBe(600_000);
    const unread = await onVideo(["pm2"]);
    await runInbox(handle, [unread.id]);
    expect((await mailsOf(unread.id)).filter((mail) => mail.userId === ids.pm2).map((mail) => mail.subject)).toEqual(["pm mentioned you on Hero"]);

    const read = await onVideo(["pm2"]);
    await runInbox(handle, [read.id]);
    await handle.db.update(notifications).set({ readAt: new Date() }).where(eq(notifications.userId, ids.pm2!));
    expect((await mailsOf(read.id)).filter((mail) => mail.userId === ids.pm2)).toEqual([]);
  });

  it("keeps the Inbox item when the person turned its mail off", async () => {
    await handle.db.insert(notificationPreferences).values({ id: generateId(), workspaceId: "a", userId: ids.pm2!, emailMentions: false, unsubscribeToken: generateId() });
    const { id } = await onVideo(["pm2"]);
    await runInbox(handle, [id]);
    expect(await toldOf("pm2")).toHaveLength(1);
    expect((await mailsOf(id)).filter((mail) => mail.userId === ids.pm2)).toEqual([]);
  });

  it("reaches people on a task, a script's draft and a script version", async () => {
    const { taskId } = await world();
    const onTask = await say("pm", `/tasks/${taskId}/comments`, { body: "Task", mentions: [ids.editor] });
    const { scriptId, versionId } = await scriptWorld({ visibility: "restricted" }, { isClientVisible: true });
    await handle.db.insert(scriptMembers).values({ workspaceId: "a", scriptId, userId: ids.editor2 });
    const onDraft = await say("pm", `/scripts/${scriptId}/comments`, { blockId: "intro", body: "Draft", mentions: [ids.editor2] });
    const onVersion = await say("pm", `/script-versions/${versionId}/comments`, { body: "Version", visibility: "client", mentions: [ids.client] });
    await runInbox(handle, [onTask, onDraft, onVersion]);
    const linkOf = async (who: Who, commentId: string) => (await inboxOf(handle, ids[who]!, "mention")).find((row) => row.targetId === commentId)?.linkUrl;
    expect(await linkOf("editor", onTask)).toBe("/projects/project-a");
    expect(await linkOf("editor2", onDraft)).toBe(`/scripts/${scriptId}`);
    expect(await linkOf("client", onVersion)).toBe(`/portal/scripts/${versionId}`);
  });
});

describe("a mention of someone who may not read it by the time it is told", () => {
  const silent = async (commentId: string, who: Who) => {
    await runInbox(handle, [commentId]);
    expect(await toldOf(who)).toEqual([]);
    expect((await mailsOf(commentId)).filter((mail) => mail.userId === ids[who])).toEqual([]);
  };

  it("is nothing once the version is hidden from the client", async () => {
    const { id, versionId } = await onVideo(["client"], { visibility: "client" });
    const response = await as("pm", "PATCH", `/videos/versions/${versionId}/visibility`, { isClientVisible: false, expectedRowVersion: 0 });
    expect(response.statusCode, response.body).toBe(200);
    await silent(id, "client");
  });

  it("is nothing once the comment is deleted", async () => {
    const { id } = await onVideo(["pm2"]);
    await handle.db.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, id));
    await silent(id, "pm2");
  });

  it("is nothing once the person has left", async () => {
    const userId = ids.gone2!;
    const [member] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, userId));
    const { id } = await onVideo(["gone2"]);
    await handle.db.delete(workspaceMembers).where(eq(workspaceMembers.id, member!.id));
    try {
      await silent(id, "gone2");
    } finally {
      await handle.db.insert(workspaceMembers).values(member!);
    }
  });

  it("is taken back, with its item, when the note leaves the client", async () => {
    const { id } = await onVideo(["client"], { visibility: "client" });
    await runInbox(handle, [id]);
    expect(await toldOf("client")).toHaveLength(1);
    const response = await as("pm", "PATCH", `/comments/${id}/audience`, { audience: "internal" });
    expect(response.statusCode, response.body).toBe(200);
    expect(await toldOf("client")).toEqual([]);
    expect((await mailsOf(id)).filter((mail) => mail.userId === ids.client)).toEqual([]);
  });

  it("tells a client nothing of the team's thread about their own note", async () => {
    const { id: note } = await onVideo([], { visibility: "client" });
    const thread = await say("pm", `/comments/${note}/discuss`, { body: "Quietly, @editor", mentions: [ids.editor] });
    await runInbox(handle, [thread]);
    for (const who of ["client", "client2"] as const) {
      expect((await handle.db.select().from(notifications).where(eq(notifications.userId, ids[who]!)))).toEqual([]);
      expect((await mailsOf(thread)).filter((mail) => mail.userId === ids[who])).toEqual([]);
    }
  });

  it("leaves no row behind for a redelivered event", async () => {
    const { id } = await onVideo(["pm2"]);
    await runInbox(handle, [id]);
    const [event] = await eventRows(handle, [id], ["comment.mentioned"]);
    await consumeInbox({ db: handle.db }, consumerEventOf(event!));
    expect(await toldOf("pm2")).toHaveLength(1);
  });
});
