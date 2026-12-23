/** What the realtime-access queue tells every realtime node. */
import { accessChangedEventSchema, REALTIME_ACCESS_CHANNEL, workspaceStatusMessageSchema } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { consumeRealtimeAccess } from "./access.js";
import { parseConsumerEvent } from "./envelope.js";

const event = (type: string, aggregateType: string, payload: object) =>
  parseConsumerEvent({ eventId: "1", type, schemaVersion: 1, workspaceId: "w", aggregateType, aggregateId: "w", aggregateSeq: 3, actor: { kind: "system", id: "billing" }, payload, occurredAt: new Date().toISOString() });

async function published(type: string, aggregateType: string, payload: object) {
  const messages: [string, unknown][] = [];
  await consumeRealtimeAccess({ publish: async (channel, message) => messages.push([channel, JSON.parse(message)]) }, event(type, aggregateType, payload));
  return messages;
}

describe("consumeRealtimeAccess", () => {
  it("names the workspace whose status moved, and nothing about the move: the nodes read what it is now", async () => {
    const messages = await published("workspace.status_changed", "workspace", { from: "active", to: "read_only" });
    expect(messages).toEqual([[REALTIME_ACCESS_CHANNEL, { workspaceId: "w", change: "workspace_status" }]]);
    expect(workspaceStatusMessageSchema.safeParse(messages[0]![1]).success).toBe(true);
    // A node of the version before this one drops it.
    expect(accessChangedEventSchema.safeParse(messages[0]![1]).success).toBe(false);
  });

  it("repeats a member's change as the API published it", async () => {
    const messages = await published("member.access_changed", "workspace_member", { userId: "u", change: "removed", projectIds: [] });
    expect(messages).toEqual([[REALTIME_ACCESS_CHANNEL, { workspaceId: "w", userId: "u", change: "removed", projectIds: [] }]]);
  });
});
