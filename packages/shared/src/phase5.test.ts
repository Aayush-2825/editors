import { describe, expect, it } from "vitest";
import {
  canAccessChatChannel,
  chatServerEventSchema,
  createChannelSchema,
} from "./phase5.js";

describe("chat channel access", () => {
  it("limits project channels to assigned members and workspace leads", () => {
    expect(
      canAccessChatChannel({
        role: "editor",
        kind: "project",
        hasProject: true,
        isProjectMember: false,
      }),
    ).toBe(false);
    expect(
      canAccessChatChannel({
        role: "scriptwriter",
        kind: "project",
        hasProject: true,
        isProjectMember: true,
      }),
    ).toBe(true);
    expect(
      canAccessChatChannel({
        role: "project_manager",
        kind: "project",
        hasProject: true,
      }),
    ).toBe(true);
  });

  it("only allows DM participants and rejects malformed channel kinds", () => {
    expect(
      canAccessChatChannel({
        role: "editor",
        kind: "dm",
        isDmMember: false,
      }),
    ).toBe(false);
    expect(
      canAccessChatChannel({
        role: "editor",
        kind: "dm",
        isDmMember: true,
      }),
    ).toBe(true);
    expect(
      createChannelSchema.safeParse({ kind: "project", name: "Cuts" }).success,
    ).toBe(false);
    expect(
      createChannelSchema.safeParse({
        kind: "workspace",
        name: "Announcements",
        projectId: "project-1",
      }).success,
    ).toBe(false);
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
