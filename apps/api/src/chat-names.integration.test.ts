/**
 * An account may be named by its address. Whatever a client is shown or sent says the part
 * before the "@" (§3B): chat projections, mention notices and their mail.
 */
import { type OutgoingEmail } from "@repo/events/consumers";
import { eq, messages, users } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliverAll, eventRows, inboxOf, runInbox } from "../test/consume.js";
import { handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

const ADDRESS = "pm.private@starship.test";
let channelId = "";
let video: Awaited<ReturnType<typeof world>>;
const mails: OutgoingEmail[] = [];
const published: { userId: string; channelId?: string }[] = [];

const ok = async (who: Who, method: "GET" | "POST", url: string, payload?: object) => {
  const response = await as(who, method, url, payload);
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response;
};
/** Everything of a mail but the address it goes to. */
const words = () => JSON.stringify(mails.filter((mail) => mail.userId === ids.client).map((mail) => ({ ...mail, to: undefined })));

beforeAll(async () => {
  await startReviewsHarness();
  channelId = json(await ok("pm", "POST", "/channels", { kind: "client", name: "with-client", projectId: "project-a" })).channel.id;
  video = await world();
  await handle.db.update(users).set({ name: ADDRESS }).where(eq(users.id, ids.pm!));
  await ok("pm", "POST", `/channels/${channelId}/messages`, { body: "Have a look", mentions: [ids.client] });
  // The client names the manager back, so that a mention of them is in the projection too.
  await ok("client", "POST", `/portal/channels/${channelId}/messages`, { body: "Looking", mentions: [ids.pm] });
  await ok("pm", "POST", `/videos/versions/${video.versionId}/comments`, { frame: null, body: "And here", visibility: "client", mentions: [ids.client] });
  const sent = await handle.db.select({ id: messages.id }).from(messages).where(eq(messages.channelId, channelId));
  await runInbox(handle, sent.map((row) => row.id), async (_channel, message) => published.push(JSON.parse(message)));
  expect((await eventRows(handle, sent.map((row) => row.id))).length).toBeGreaterThan(0);
  await deliverAll(handle, "a", (mail) => mails.push(mail));
}, 120_000);
afterAll(stopHarness);

describe("a manager whose name is their address", () => {
  it("is a name without it in everything the client reads", async () => {
    for (const url of ["/portal/channels", `/portal/channels/${channelId}/messages`, `/portal/channels/${channelId}/mention-candidates`]) {
      expect((await ok("client", "GET", url)).body, url).not.toContain("@starship.test");
    }
    const { messages } = json(await ok("client", "GET", `/portal/channels/${channelId}/messages`));
    expect(messages[0].author.name).toBe("pm.private");
    expect(messages[1].mentions).toEqual([{ name: "pm.private" }]);
  });

  it("is a name without it in the client's notices, for a chat mention and a comment mention", async () => {
    const told = await inboxOf(handle, ids.client!, "mention");
    expect(told.map((row) => row.title).sort()).toEqual(["pm.private mentioned you in #with-client", "pm.private mentioned you on Hero"]);
    expect(JSON.stringify(told.map((row) => [row.title, row.body]))).not.toContain("@starship.test");
  });

  it("has its channel said to the realtime server, which checks it before sending", () => {
    expect(published.find((one) => one.userId === ids.client)).toMatchObject({ channelId });
  });

  it("is a name without it in the client's mail", () => {
    expect(mails.filter((mail) => mail.userId === ids.client).map((mail) => mail.subject).sort()).toEqual(["pm.private mentioned you in #with-client", "pm.private mentioned you on Hero"]);
    expect(words()).not.toContain("pm.private@starship.test");
  });
});
