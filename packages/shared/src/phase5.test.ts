import { describe, expect, it } from "vitest";
import {
  chatServerEventSchema,
  createChannelSchema,
} from "./phase5.js";

describe("new channels", () => {
  it("needs a project for a project or client channel, and none for a workspace one", () => {
    expect(createChannelSchema.safeParse({ kind: "project", name: "Cuts" }).success).toBe(false);
    expect(createChannelSchema.safeParse({ kind: "client", name: "Cuts" }).success).toBe(false);
    expect(createChannelSchema.safeParse({ kind: "workspace", name: "Announcements", projectId: "project-1" }).success).toBe(false);
  });
});

describe("chat server events", () => {
  it("validates authoritative message events", () => {
    expect(
      chatServerEventSchema.safeParse({
        type: "message.created",
        workspaceId: "ws-1",
        channelId: "chan-1",
        messageId: "msg-1",
        message: { id: "msg-1", body: "Hello" },
      }).success,
    ).toBe(true);
    expect(
      chatServerEventSchema.safeParse({
        type: "unknown",
        workspaceId: "ws-1",
        channelId: "chan-1",
      }).success,
    ).toBe(false);
  });
});
