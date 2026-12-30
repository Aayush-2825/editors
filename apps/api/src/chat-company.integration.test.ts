/**
 * A client channel belongs to the company it was made for (CONVERSATIONS-PLAN §3B). Moving its
 * project to another company shows that company nothing of it, archived or not.
 */
import { clients, count, eq, generateId, messages, outboxEvents, waitForLockWaits, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarnessWith, stopHarness, type Who } from "../test/reviews-harness.js";

const SECRET = "Company A's numbers";
const NAME = "company-a-room";
const published: unknown[] = [];

const ok = async (who: Who, method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: object, status?: number) => {
  const response = await as(who, method, url, payload);
  if (status === undefined) expect(response.statusCode, response.body).toBeLessThan(300);
  else expect(response.statusCode, response.body).toBe(status);
  return json(response);
};
const grant = (projectId: string, who: "client" | "client2") => ok("owner", "PUT", `/projects/${projectId}/client-access`, { memberId: `m-${who}`, granted: true });
const move = (projectId: string, clientId: string) => ok("owner", "PATCH", `/projects/${projectId}`, { clientId });
const listed = async (who: Who) => (await ok(who, "GET", "/portal/channels")).channels.map((one: { id: string }) => one.id) as string[];

/** A new project of company A with its client channel and one message from each side. */
async function companyA() {
  const projectId = (await ok("owner", "POST", "/projects", { name: `film ${generateId()}`, clientId: "client-a" })).project.id as string;
  await grant(projectId, "client");
  const channelId = (await ok("pm", "POST", "/channels", { kind: "client", name: NAME, projectId })).channel.id as string;
  const messageId = (await ok("pm", "POST", `/channels/${channelId}/messages`, { body: SECRET })).message.id as string;
  await ok("client", "POST", `/portal/channels/${channelId}/messages`, { body: "Understood" });
  return { projectId, channelId, messageId };
}

/** Every way company B's contact could reach a channel or its message. */
async function closed(channelId: string, messageId: string) {
  expect(await listed("client2")).not.toContain(channelId);
  for (const [method, url, payload] of [
    ["GET", `/portal/channels/${channelId}/messages`, undefined],
    ["GET", `/portal/channels/${channelId}/mention-candidates`, undefined],
    ["POST", `/portal/channels/${channelId}/messages`, { body: "hello" }],
    ["POST", `/portal/channels/${channelId}/read`, undefined],
    ["PATCH", `/portal/messages/${messageId}`, { body: "changed" }],
    ["POST", `/portal/messages/${messageId}/reactions`, { emoji: "👍" }],
  ] as const) {
    const response = await as("client2", method, url, payload);
    expect(response.statusCode, `${method} ${url} ${response.body}`).toBe(404);
  }
}

beforeAll(async () => {
  await startReviewsHarnessWith(undefined, { publishChatEvent: (event) => void published.push(event) });
  await handle.db.insert(clients).values({ id: "client-beta", workspaceId: "a", name: "Company B" });
  await handle.db.update(workspaceMembers).set({ clientId: "client-beta" }).where(eq(workspaceMembers.id, "m-client2"));
}, 120_000);
afterAll(stopHarness);

describe("a project moved from company A to company B", () => {
  it("keeps A's open channel from B, and gives B one of its own", async () => {
    const a = await companyA();
    await move(a.projectId, "client-beta");
    await grant(a.projectId, "client2");

    await closed(a.channelId, a.messageId);
    expect(await listed("client")).not.toContain(a.channelId);
    // The team keeps the history, and adds nothing to it.
    expect((await ok("pm", "GET", `/channels/${a.channelId}/messages`)).messages.map((one: { body: string }) => one.body)).toContain(SECRET);
    await ok("pm", "POST", `/channels/${a.channelId}/messages`, { body: "x", mentions: [ids.client2] }, 409);

    const b = (await ok("pm", "POST", "/channels", { kind: "client", name: "company-b-room", projectId: a.projectId }, 201)).channel.id as string;
    expect(b).not.toBe(a.channelId);
    expect(await listed("client2")).toEqual([b]);
    expect((await ok("client2", "GET", `/portal/channels/${b}/messages`)).messages).toEqual([]);
    await ok("pm", "POST", "/channels", { kind: "client", name: "again", projectId: a.projectId }, 409);

    // Back with A, A's channel is A's again and B's is closed to it.
    await move(a.projectId, "client-a");
    await grant(a.projectId, "client");
    expect(await listed("client")).toContain(a.channelId);
    expect(await listed("client")).not.toContain(b);
  });

  it("does not open A's archived channel again for B", async () => {
    const a = await companyA();
    await ok("pm", "POST", `/channels/${a.channelId}/archive`);
    await move(a.projectId, "client-beta");
    await grant(a.projectId, "client2");
    await closed(a.channelId, a.messageId);

    const made = await ok("pm", "POST", "/channels", { kind: "client", name: "company-b-room", projectId: a.projectId }, 201);
    expect(made.channel.id).not.toBe(a.channelId);
    expect(made.channel.name).toBe("company-b-room");
    expect((await ok("client2", "GET", `/portal/channels/${made.channel.id}/messages`)).messages).toEqual([]);
    await closed(a.channelId, a.messageId);
    expect((await ok("pm", "GET", "/channels")).channels.map((one: { id: string }) => one.id)).not.toContain(a.channelId);

    // With both archived, B's is the one opened again and A's stays shut.
    await ok("pm", "POST", `/channels/${made.channel.id}/archive`);
    expect((await ok("pm", "POST", "/channels", { kind: "client", name: "again", projectId: a.projectId }, 200)).channel.id).toBe(made.channel.id);
    await ok("pm", "GET", `/channels/${a.channelId}/messages`);
    expect((await ok("pm", "GET", "/channels")).channels.map((one: { id: string }) => one.id)).not.toContain(a.channelId);

    // A's own is still the one opened again when the project returns.
    await move(a.projectId, "client-a");
    expect((await ok("pm", "POST", "/channels", { kind: "client", name: "again", projectId: a.projectId }, 200)).channel.id).toBe(a.channelId);
  });
});

describe("the team, in a channel whose project is now another company's", () => {
  const written = async () => ({
    messages: (await handle.db.select({ n: count() }).from(messages))[0]!.n,
    events: (await handle.db.select({ n: count() }).from(outboxEvents))[0]!.n,
    frames: published.length,
  });
  const perm = async (channelId: string) => (await ok("pm", "GET", "/channels")).channels.find((one: { id: string }) => one.id === channelId)._perm;
  const say = (channelId: string, status: number) => ok("pm", "POST", `/channels/${channelId}/messages`, { body: "For you", mentions: [ids.owner] }, status);

  it("reads the history and writes nothing into it, until the project is that company's again", async () => {
    const a = await companyA();
    expect(await perm(a.channelId)).toHaveProperty("actions", expect.arrayContaining(["post"]));
    await move(a.projectId, "client-beta");
    const before = await written();

    expect((await say(a.channelId, 409)).code).toBe("CHANNEL_COMPANY_CHANGED");
    expect((await ok("pm", "PATCH", `/messages/${a.messageId}`, { body: "Rewritten" }, 409)).code).toBe("CHANNEL_COMPANY_CHANGED");
    expect(await written()).toEqual(before);
    expect(await perm(a.channelId)).toMatchObject({ denied: { post: "state" } });
    expect((await ok("pm", "GET", `/channels/${a.channelId}/messages`)).messages.map((one: { body: string }) => one.body)).toEqual([SECRET, "Understood"]);

    const b = (await ok("pm", "POST", "/channels", { kind: "client", name: "company-b-room", projectId: a.projectId }, 201)).channel;
    // What tells the two apart to the team.
    expect(b.clientId).toBe("client-beta");
    expect((await ok("pm", "GET", "/channels")).channels.find((one: { id: string }) => one.id === a.channelId).clientId).toBe("client-a");
    await say(b.id, 201);

    await move(a.projectId, "client-a");
    await say(a.channelId, 201);
    await say(b.id, 409);
  });

  /**
   * The route has allowed the write; the project moves while it waits for the channel's row, which
   * a move does not take. Only the look under that lock can still refuse it.
   */
  it.each(["send", "edit"] as const)("refuses a %s that was allowed before the move and waited out the channel", async (kind) => {
    const a = await companyA();
    const holder = await handle.pool.connect();
    let answer: ReturnType<typeof as> | undefined;
    let before: Awaited<ReturnType<typeof written>> | undefined;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM channels WHERE id = $1 FOR UPDATE", [a.channelId]);
      answer = Promise.resolve(
        kind === "send"
          ? as("pm", "POST", `/channels/${a.channelId}/messages`, { body: "For you" })
          : as("pm", "PATCH", `/messages/${a.messageId}`, { body: "Rewritten" }),
      ) as ReturnType<typeof as>;
      await waitForLockWaits(handle.pool, 1);
      await move(a.projectId, "client-beta");
      // The move tells of itself; from here on nothing more may be written.
      before = await written();
      await holder.query("COMMIT");
    } finally {
      // A no-op after the commit; releases the row if a step above gave up.
      await holder.query("ROLLBACK");
      holder.release();
    }
    const response = await answer!;
    expect([response.statusCode, json(response).code], response.body).toEqual([409, "CHANNEL_COMPANY_CHANGED"]);
    expect(await written()).toEqual(before);
  });
});
