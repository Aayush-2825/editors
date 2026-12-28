/**
 * The daily digest (CONVERSATIONS-PLAN §6): from 08:00 on a weekday in the person's zone,
 * once a day, with only what they may see, and nothing when there is nothing.
 */
import { digestDue, runDailyDigests, type Digest } from "@repo/events/consumers";
import { comments, eq, generateId, notificationPreferences, notifications, scriptMembers, tasks, users, versions, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runInbox } from "../test/consume.js";
import { handle } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { as, ids, json, open, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";
import { scriptWorld } from "../test/script-reviews.js";

beforeAll(startReviewsHarness, 120_000);
afterAll(stopHarness);
beforeEach(async () => {
  await handle.db.delete(notifications).where(eq(notifications.workspaceId, "a"));
  await handle.db.delete(notificationPreferences).where(eq(notificationPreferences.workspaceId, "a"));
  await handle.db.update(tasks).set({ assigneeId: null }).where(eq(tasks.workspaceId, "a"));
});

/** Monday 4 January 2027, 09:00 UTC. */
const MONDAY = new Date("2027-01-04T09:00:00.000Z");
const at = (iso: string) => new Date(iso);

async function digests(now: Date = MONDAY) {
  const sent: Digest[] = [];
  await runDailyDigests({ db: handle.db, now: () => now, send: async (digest) => void sent.push(digest), log: (message) => expect.fail(message) });
  return sent;
}
const of = (sent: readonly Digest[], who: Who) => sent.filter((one) => one.userId === ids[who]);
const textsOf = (sent: readonly Digest[], who: Who) => of(sent, who).flatMap((one) => one.lines.map((line) => line.text));

const prefs = (who: Who, over: Partial<typeof notificationPreferences.$inferInsert> = {}) =>
  handle.db.insert(notificationPreferences).values({ id: generateId(), workspaceId: "a", userId: ids[who]!, unsubscribeToken: generateId(), ...over });
const prefsRow = async (who: Who) => (await handle.db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, ids[who]!)))[0]!;

/** A task of theirs, due when said. */
async function dueTask(who: Who, dueAt: Date, title = "Hero film") {
  const { taskId } = await world();
  await handle.db.update(tasks).set({ assigneeId: ids[who], dueAt, title }).where(eq(tasks.id, taskId));
  return taskId;
}

describe("when it goes", () => {
  it.each([
    ["before eight", "2027-01-04T07:45:00Z", "UTC", false],
    ["from eight", "2027-01-04T08:00:00Z", "UTC", true],
    ["on a Saturday", "2027-01-02T09:00:00Z", "UTC", false],
    ["on a Sunday", "2027-01-03T09:00:00Z", "UTC", false],
    ["at eight in Kolkata", "2027-01-04T02:30:00Z", "Asia/Kolkata", true],
    ["before eight in New York", "2027-01-04T12:45:00Z", "America/New_York", false],
    ["for an unknown zone, as UTC", "2027-01-04T08:00:00Z", "Mars/Olympus", true],
  ])("%s", (_when, instant, zone, due) => {
    expect(digestDue(at(instant), zone, { start: null, end: null })).toBe(due);
  });

  it("waits out quiet hours, and is not dropped by a whole quiet day", () => {
    const quiet = { start: 7, end: 11 };
    expect(digestDue(at("2027-01-04T09:00:00Z"), "UTC", quiet)).toBe(false);
    expect(digestDue(at("2027-01-04T11:00:00Z"), "UTC", quiet)).toBe(true);
    const allDay = { start: 8, end: 0 };
    expect(digestDue(at("2027-01-04T09:00:00Z"), "UTC", allDay)).toBe(false);
    expect(digestDue(at("2027-01-04T00:15:00Z"), "UTC", allDay)).toBe(true);
  });

  it("is once a local day, by the person's zone or else the workspace's", async () => {
    await dueTask("editor", at("2027-01-04T10:00:00Z"));
    await handle.db.update(workspaces).set({ timeZone: "Asia/Kolkata" }).where(eq(workspaces.id, "a"));
    try {
      expect(of(await digests(at("2027-01-04T02:15:00Z")), "editor")).toEqual([]);
      expect(of(await digests(at("2027-01-04T02:30:00Z")), "editor")).toHaveLength(1);
      expect(of(await digests(at("2027-01-04T02:45:00Z")), "editor")).toEqual([]);
      // Their own zone moves their eight o'clock, not the day already sent.
      await handle.db.update(notificationPreferences).set({ timeZone: "America/New_York" }).where(eq(notificationPreferences.userId, ids.editor!));
      expect(of(await digests(at("2027-01-04T13:00:00Z")), "editor")).toEqual([]);
      expect(of(await digests(at("2027-01-05T13:00:00Z")), "editor")).toHaveLength(1);
      expect((await prefsRow("editor")).digestSentFor).toBe("2027-01-05");
    } finally {
      await handle.db.update(workspaces).set({ timeZone: "UTC" }).where(eq(workspaces.id, "a"));
    }
  });

  it.each([["first"], ["second"]])("goes once when two workers meet, the %s let through first", async (which) => {
    await dueTask("editor", at("2027-01-04T10:00:00Z"));
    await prefs("editor");
    const { id } = await prefsRow("editor");
    const [a, b] = [[] as Digest[], [] as Digest[]];
    const run = (into: Digest[]) => () => runDailyDigests({ db: handle.db, now: () => MONDAY, send: async (digest) => void into.push(digest) });
    const [early, late] = which === "first" ? [a, b] : [b, a];
    await inOrder({ table: "notification_preferences", id }, run(early), run(late));
    expect(of(early, "editor")).toHaveLength(1);
    expect(of(late, "editor")).toEqual([]);
  });

  it.each([
    ["accepts it", async () => undefined],
    ["times out", async () => Promise.reject(Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }))],
    ["refuses it", async () => Promise.reject(new Error("550 refused"))],
  ])("is offered to the transport at most once a day when it %s", async (_how, answer) => {
    await dueTask("editor", at("2027-01-04T10:00:00Z"));
    let calls = 0;
    const send = async (digest: Digest) => {
      if (digest.userId !== ids.editor) return;
      calls += 1;
      await answer();
    };
    for (let tick = 0; tick < 8; tick += 1) {
      await runDailyDigests({ db: handle.db, now: () => new Date(MONDAY.getTime() + tick * 15 * 60_000), send, log: () => undefined });
    }
    expect(calls).toBe(1);
    expect((await prefsRow("editor")).digestSentFor).toBe("2027-01-04");
  });

  it("goes at eight by the person's own zone, not the workspace's", async () => {
    await dueTask("editor", at("2027-01-04T20:00:00Z"));
    await prefs("editor", { timeZone: "America/New_York" });
    // Eight in the workspace's zone, three in the morning in theirs.
    expect(of(await digests(at("2027-01-04T08:00:00Z")), "editor")).toEqual([]);
    expect(of(await digests(at("2027-01-04T12:45:00Z")), "editor")).toEqual([]);
    expect(of(await digests(at("2027-01-04T13:00:00Z")), "editor")).toHaveLength(1);
  });
});

describe("what it says", () => {
  it("is nothing when there is nothing", async () => {
    expect(await digests()).toEqual([]);
  });

  it("lists what is due today and overdue, and not what is due tomorrow or done", async () => {
    await dueTask("editor", at("2027-01-04T23:00:00Z"), "Today");
    await dueTask("editor", at("2027-01-01T10:00:00Z"), "Late");
    await dueTask("editor", at("2027-01-05T01:00:00Z"), "Tomorrow");
    expect(textsOf(await digests(), "editor")).toEqual(["Overdue: Late (Aurora film)", "Due today: Today (Aurora film)"]);
  });

  it("lists reviews waiting and unread mentions, and drops what they may no longer see", async () => {
    const set = await world();
    await open(set, "pm", { reviewers: [{ userId: ids.pm2 }] });
    const posted = await as("pm", "POST", `/videos/versions/${set.versionId}/comments`, { frame: null, body: "@pm2 look", mentions: [ids.pm2] });
    const commentId = json(posted).comment.id as string;
    await runInbox(handle, [commentId]);
    expect(textsOf(await digests(), "pm2")).toEqual(["Hero v1", "pm mentioned you on Hero"]);

    // Read, or deleted since: not listed.
    await handle.db.update(notificationPreferences).set({ digestSentFor: null }).where(eq(notificationPreferences.userId, ids.pm2!));
    await handle.db.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, commentId));
    expect(textsOf(await digests(), "pm2")).toEqual(["Hero v1"]);
    await handle.db.update(notificationPreferences).set({ digestSentFor: null }).where(eq(notificationPreferences.userId, ids.pm2!));
    await handle.db.update(versions).set({ deletedAt: new Date(), purgeAfter: at("2027-02-01T00:00:00Z") }).where(eq(versions.id, set.versionId));
    expect(of(await digests(), "pm2")).toEqual([]);
  });

  it("is off for a client until they ask, and then theirs holds no internal thing", async () => {
    const set = await world();
    const path = `/videos/versions/${set.versionId}/comments`;
    const mine = json(await as("client", "POST", path, { frame: null, body: "Question" })).comment.id as string;
    const answered = await as("pm", "POST", path, { frame: null, body: "Answer", parentId: mine });
    expect(answered.statusCode, answered.body).toBe(201);
    const thread = json(await as("pm", "POST", `/comments/${mine}/discuss`, { body: "Quietly" })).comment.id as string;
    await as("pm", "POST", path, { frame: null, body: "Hush", parentId: thread });
    await handle.db.update(comments).set({ createdAt: at("2027-01-04T08:00:00Z") }).where(eq(comments.versionId, set.versionId));

    expect(of(await digests(), "client")).toEqual([]);
    const asked = await as("client", "PATCH", "/notification-preferences", { emailDailyDigest: true, timeZone: "UTC" });
    expect(asked.statusCode, asked.body).toBe(200);
    expect(textsOf(await digests(), "client")).toEqual(["pm replied: Answer"]);
  });

  const again = (who: Who) => handle.db.update(notificationPreferences).set({ digestSentFor: null }).where(eq(notificationPreferences.userId, ids[who]!));

  it("leaves out a mention on what the person may no longer see, though the comment is there", async () => {
    const { scriptId } = await scriptWorld({ visibility: "restricted" });
    await handle.db.insert(scriptMembers).values({ workspaceId: "a", scriptId, userId: ids.editor2 });
    const posted = await as("pm", "POST", `/scripts/${scriptId}/comments`, { blockId: "intro", body: "@editor2 look", mentions: [ids.editor2] });
    expect(posted.statusCode, posted.body).toBe(201);
    await runInbox(handle, [json(posted).comment.id as string]);
    expect(textsOf(await digests(), "editor2")).toContain("pm mentioned you on Opening");

    await handle.db.delete(scriptMembers).where(eq(scriptMembers.scriptId, scriptId));
    await again("editor2");
    expect(textsOf(await digests(), "editor2")).not.toContain("pm mentioned you on Opening");
  });

  it("leaves out a reply on a version the client may no longer see, though the reply is there", async () => {
    const set = await world();
    const path = `/videos/versions/${set.versionId}/comments`;
    const mine = json(await as("client", "POST", path, { frame: null, body: "Question" })).comment.id as string;
    const answered = await as("pm", "POST", path, { frame: null, body: "Seen it", parentId: mine });
    expect(answered.statusCode, answered.body).toBe(201);
    await handle.db.update(comments).set({ createdAt: at("2027-01-04T08:00:00Z") }).where(eq(comments.versionId, set.versionId));
    await prefs("client", { emailDailyDigest: true });
    expect(textsOf(await digests(), "client")).toContain("pm replied: Seen it");

    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, set.versionId));
    await again("client");
    expect(textsOf(await digests(), "client")).not.toContain("pm replied: Seen it");
  });

  it("names who replied without their address, where the name is one", async () => {
    const set = await world();
    const path = `/videos/versions/${set.versionId}/comments`;
    const mine = json(await as("client", "POST", path, { frame: null, body: "Question" })).comment.id as string;
    const answered = await as("pm", "POST", path, { frame: null, body: "On it", parentId: mine });
    expect(answered.statusCode, answered.body).toBe(201);
    await handle.db.update(comments).set({ createdAt: at("2027-01-04T08:00:00Z") }).where(eq(comments.versionId, set.versionId));
    await prefs("client", { emailDailyDigest: true });
    await handle.db.update(users).set({ name: "pm.private@starship.test" }).where(eq(users.id, ids.pm!));
    try {
      const texts = textsOf(await digests(), "client");
      expect(texts).toContain("pm.private replied: On it");
      expect(texts.join("\n")).not.toContain("@starship.test");
    } finally {
      await handle.db.update(users).set({ name: "pm" }).where(eq(users.id, ids.pm!));
    }
  });

  it("creates a client's preferences with the digest off, and refuses a zone that is none", async () => {
    expect(json(await as("client", "GET", "/notification-preferences")).preferences.emailDailyDigest).toBe(false);
    expect(json(await as("pm", "GET", "/notification-preferences")).preferences.emailDailyDigest).toBe(true);
    expect((await as("pm", "PATCH", "/notification-preferences", { timeZone: "Mars/Olympus" })).statusCode).toBe(400);
  });

  it("is not sent to who turned it off", async () => {
    await dueTask("editor", at("2027-01-04T10:00:00Z"));
    await prefs("editor", { emailDailyDigest: false });
    expect(of(await digests(), "editor")).toEqual([]);
  });
});
