/**
 * "Ready to send to the client" is done once the version is sent: it is read and
 * archived for everyone who was told, with the send, and nothing else is touched.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, notifications, projectMemberAssignments, reviewRequests, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { consumeInbox } from "@repo/events/consumers";
import { consumerEventOf, eventRows, runInbox } from "../test/consume.js";
import { inOrder } from "../test/in-order.js";
import { handle } from "../test/fixtures.js";
import { as, decide, ids, json, open, startReviewsHarness, stopHarness, versionRow, world } from "../test/reviews-harness.js";

beforeAll(async () => {
  await startReviewsHarness();
  const [pm] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, ids.pm));
  await handle.db.insert(projectMemberAssignments).values({ id: randomUUID(), workspaceId: "a", projectId: "project-a", memberId: pm!.id }).onConflictDoNothing();
}, 90_000);
afterAll(stopHarness);

/** A version that passed internal review; its request's id. */
async function approved() {
  const w = await world();
  const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
  expect((await decide("pm", requestId)).statusCode).toBe(201);
  return { ...w, requestId };
}
const itemsOf = (requestIds: string[]) =>
  handle.db.select().from(notifications).where(and(inArray(notifications.targetId, requestIds))).orderBy(asc(notifications.id));
const readyOf = async (requestId: string) => (await itemsOf([requestId])).filter((row) => row.type === "send_to_client_ready");
const send = async (versionId: string, key = randomUUID()) =>
  as("pm", "POST", `/videos/versions/${versionId}/send-to-client`, { expectedRowVersion: (await versionRow(versionId)).rowVersion, clientUserIds: [ids.client] }, key);

describe("sending a version to the client", () => {
  it("puts its ready items away for every recipient, and nothing else", async () => {
    const [sent, other] = [await approved(), await approved()];
    await runInbox(handle, [sent.requestId, other.requestId]);
    const before = await itemsOf([sent.requestId, other.requestId]);
    expect((await readyOf(sent.requestId)).map((row) => row.userId)).toEqual(expect.arrayContaining([ids.owner, ids.pm]));
    expect((await readyOf(sent.requestId)).filter((row) => row.readAt || row.archivedAt)).toEqual([]);

    const response = await send(sent.versionId);
    expect(response.statusCode, response.body).toBe(201);

    for (const row of await readyOf(sent.requestId)) expect(row).toMatchObject({ readAt: expect.any(Date), archivedAt: expect.any(Date) });
    const touched = (row: { type: string; targetId: string | null }) => row.type === "send_to_client_ready" && row.targetId === sent.requestId;
    const after = await itemsOf([sent.requestId, other.requestId]);
    expect(after.filter((row) => !touched(row))).toEqual(before.filter((row) => !touched(row)));
  });

  it("changes nothing the second time", async () => {
    const sent = await approved();
    await runInbox(handle, [sent.requestId]);
    const version = await versionRow(sent.versionId);
    const key = randomUUID();
    const body = { expectedRowVersion: version.rowVersion, clientUserIds: [ids.client] };
    expect((await as("pm", "POST", `/videos/versions/${sent.versionId}/send-to-client`, body, key)).statusCode).toBe(201);
    const first = await readyOf(sent.requestId);
    expect(first.every((row) => row.readAt && row.archivedAt)).toBe(true);
    expect((await as("pm", "POST", `/videos/versions/${sent.versionId}/send-to-client`, body, key)).statusCode).toBe(201);
    expect((await send(sent.versionId)).statusCode).toBe(409);
    expect(await readyOf(sent.requestId)).toEqual(first);
  });

  it("an Inbox that hears of the approval only afterwards tells nobody to send it", async () => {
    const sent = await approved();
    expect((await send(sent.versionId)).statusCode).toBe(201);
    await runInbox(handle, [sent.requestId]);
    expect(await readyOf(sent.requestId)).toEqual([]);
    const [request] = await handle.db.select().from(reviewRequests).where(eq(reviewRequests.id, sent.requestId));
    expect(request!.status).toBe("approved");
  });

  it.each(["the send first", "the Inbox first"])("sent while the Inbox is telling, %s: nothing is left to do", async (order) => {
    const sent = await approved();
    const [completed] = await eventRows(handle, [sent.requestId], ["review.completed"]);
    const consume = () => consumeInbox({ db: handle.db }, consumerEventOf(completed!));
    const sending = async () => (await send(sent.versionId)).statusCode;
    const held = { table: "versions", id: sent.versionId } as const;
    if (order === "the send first") {
      // `send` reads the version before it waits, so its row version is the current one.
      const [status] = await inOrder(held, sending, consume);
      expect(status).toBe(201);
      expect(await readyOf(sent.requestId)).toEqual([]);
    } else {
      const [, status] = await inOrder(held, consume, sending);
      expect(status).toBe(201);
      const rows = await readyOf(sent.requestId);
      expect(rows.map((row) => row.userId)).toEqual(expect.arrayContaining([ids.owner, ids.pm]));
      expect(rows.every((row) => row.readAt && row.archivedAt)).toBe(true);
    }
  });
});
