/** The chat lists ask a fixed number of queries, however much they hold. */
import { eq, generateId, messageMentions, messageReactions, messages, channels } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { queriesOf } from "../test/queries.js";
import { as, ids, json, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

const channel = async (name: string) => {
  const response = await as("pm", "POST", "/channels", { kind: "client", name, projectId: "project-a" });
  return json(response).channel.id as string;
};
const get = async (who: Who, url: string) => {
  const response = await as(who, "GET", url);
  expect(response.statusCode, response.body).toBe(200);
};

describe("query counts", () => {
  it("of a page of messages are the same for 1 and for 50, for the team and for the client", async () => {
    const w = await world();
    const channelId = await channel("counted");
    const add = async (from: number, count: number) => {
      for (let at = from; at < from + count; at++) {
        const id = generateId();
        await handle.db.insert(messages).values({ id, workspaceId: "a", channelId, authorUserId: at % 2 ? ids.pm : ids.owner, body: `m${at}` });
        await handle.db.insert(messageReactions).values({ id: generateId(), workspaceId: "a", messageId: id, userId: ids.pm, emoji: "👍" });
        await handle.db.insert(messageMentions).values({ workspaceId: "a", messageId: id, userId: ids.client });
        const sent = await as("pm", "POST", `/channels/${channelId}/messages`, { body: `ref ${at}`, references: [{ kind: "deliverable", id: w.deliverableId }] }, null);
        if (at === 0) expect(sent.statusCode, sent.body).toBe(201);
        if (sent.statusCode === 429) await handle.db.update(messages).set({ createdAt: new Date(Date.now() - 60_000) }).where(eq(messages.channelId, channelId));
      }
    };
    await add(0, 1);
    const staff = () => get("pm", `/channels/${channelId}/messages?limit=100`);
    const theirs = () => get("client", `/portal/channels/${channelId}/messages?limit=100`);
    const [staffOne, clientOne] = [await queriesOf(staff), await queriesOf(theirs)];
    await add(1, 49);
    expect([await queriesOf(staff), await queriesOf(theirs)]).toEqual([staffOne, clientOne]);
    expect(staffOne).toBeGreaterThan(0);
  });

  it("of the channel list are the same for 1 and for 50", async () => {
    const list = () => get("pm", "/channels");
    const one = await queriesOf(list);
    await handle.db.insert(channels).values(Array.from({ length: 50 }, (_, at) => ({ id: generateId(), workspaceId: "a", kind: "workspace" as const, name: `n${at}` })));
    expect(await queriesOf(list)).toBe(one);
    expect(one).toBeGreaterThan(0);
  });
});
