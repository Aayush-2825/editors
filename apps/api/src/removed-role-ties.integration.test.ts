/**
 * Two `member.removed` rows of one person can carry the same moment. The later
 * id then says what they were, the same on every read.
 */
import { randomUUID } from "node:crypto";
import { auditLogs, comments, generateId, users } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness, world } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

/** Someone who has left, removed twice at one moment: an editor by the lower id, a client by the higher. */
async function leftTwice() {
  const userId = randomUUID();
  await handle.db.insert(users).values({ id: userId, name: "Twice Gone", email: `${userId}@x.test`, emailVerified: true });
  const createdAt = new Date();
  for (const [id, removedRole] of [[`tie-1-${userId}`, "editor"], [`tie-2-${userId}`, "client_reviewer"]] as const) {
    await handle.db.insert(auditLogs).values({
      id, workspaceId: "a", actorUserId: ids.owner, action: "member.removed", targetType: "member", targetId: id,
      metadata: { removedUserId: userId, removedRole }, createdAt,
    });
  }
  return userId;
}

describe("two removals at one moment", () => {
  it("the audit list calls the actor what the later id says", async () => {
    const userId = await leftTwice();
    const id = randomUUID();
    await handle.db.insert(auditLogs).values({ id, workspaceId: "a", actorUserId: userId, action: "comment.resolved", targetType: "workspace", targetId: "a", metadata: {} });
    const response = await as("owner", "GET", "/audit-logs?limit=100");
    expect(response.statusCode, response.body).toBe(200);
    const row = (json(response).auditLogs as { id: string; actor: { kind: string } }[]).find((entry) => entry.id === id)!;
    expect(row.actor.kind).toBe("client");
  });

  it("a note of theirs stays a client's note", async () => {
    const userId = await leftTwice();
    const { versionId } = await world();
    const id = generateId();
    await handle.db.insert(comments).values({ id, workspaceId: "a", versionId, authorUserId: userId, body: { type: "doc" }, plainText: "from outside", audience: "client" });
    const response = await as("pm", "PATCH", `/comments/${id}/audience`, { audience: "internal" });
    expect([response.statusCode, json(response).code]).toEqual([409, "COMMENT_SEEN"]);
  });
});
