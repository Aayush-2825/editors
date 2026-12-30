import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InboxItem } from "@repo/shared";
import { InboxPreview } from "@/components/inbox/inbox-preview";
import { NotificationProvider } from "@/components/notifications/notification-provider";
import { ApiClientError } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { renderWithTooltips } from "./render";

const socket = vi.hoisted(() => {
  const handlers = new Map<string, () => void>();
  return {
    handlers,
    on: (event: string, handler: () => void) => handlers.set(event, handler),
    off: (event: string) => handlers.delete(event),
  };
});

vi.mock("@/components/chat/chat-realtime-provider", () => ({ useChatRealtime: () => ({ socket }) }));
vi.mock("@/components/providers", () => ({ useWorkspaceSession: () => null }));

afterEach(cleanup);

describe("accepting an invitation before the address is confirmed", () => {
  it("says to confirm the address, in fixed words", () => {
    const refusal = new ApiClientError(403, "EMAIL_UNVERIFIED", "server sentence");
    expect(errorCopy(refusal, "Could not accept invitation.")).toBe(
      "Confirm your email first: open the link we sent you, then accept the invitation.",
    );
  });
});

describe("something arriving", () => {
  it("reads the tasks of an open project again with its videos", () => {
    const client = new QueryClient();
    client.setQueryData(["edited", "p1"], 1);
    client.setQueryData(["tasks", "of-project", "p1"], 1);
    client.setQueryData(["tasks", "count", "p1"], 1);
    client.setQueryData(["tasks", "statuses"], 1);
    render(
      <QueryClientProvider client={client}>
        <NotificationProvider>{null}</NotificationProvider>
      </QueryClientProvider>,
    );
    act(() => socket.handlers.get("notification:new")!());
    const stale = (...key: string[]) => client.getQueryState(key)?.isInvalidated;
    expect(stale("edited", "p1")).toBe(true);
    expect(stale("tasks", "of-project", "p1")).toBe(true);
    expect(stale("tasks", "count", "p1")).toBe(true);
    expect(stale("tasks", "statuses")).toBe(false);
  });

  it("reads an open version, its comments, the review queue and the tasks again", () => {
    const client = new QueryClient();
    const open = [
      ["version", "v1"],
      ["version", "v1", "comments"],
      ["review-queue", "waiting", null, null],
      ["tasks", "board", {}],
      ["tasks", "list", {}],
    ];
    for (const key of open) client.setQueryData(key, 1);
    render(
      <QueryClientProvider client={client}>
        <NotificationProvider>{null}</NotificationProvider>
      </QueryClientProvider>,
    );
    act(() => socket.handlers.get("notification:new")!());
    for (const key of open) expect(client.getQueryState(key)?.isInvalidated, key.join(" ")).toBe(true);
  });
});

describe("the Inbox preview", () => {
  it("shows two equal lines of one item without a key clash", () => {
    const complaints = vi.spyOn(console, "error").mockImplementation(() => {});
    const item = {
      id: "n1",
      kind: "notification",
      type: "delivered",
      title: "Final files ready",
      body: "Spring",
      actor: null,
      project: { id: "p1", name: "Spring" },
      groupSize: 1,
      isRead: false,
      linkUrl: null,
      createdAt: "2026-12-01T00:00:00Z",
    } as unknown as InboxItem;
    renderWithTooltips(<InboxPreview item={item} onOpen={vi.fn()} onRead={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getAllByText("Spring")).toHaveLength(2);
    expect(complaints).not.toHaveBeenCalled();
    complaints.mockRestore();
  });
});
