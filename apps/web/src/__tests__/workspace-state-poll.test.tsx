/** B7f: no event tells the browser of a lock, so an open page asks, and then reads everything again. */
import * as React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StaffProviders, useWorkspaceSession } from "@/components/providers";
import { STATE_POLL_MS } from "@/lib/state-poll";

const mocks = vi.hoisted(() => ({ getCurrentWorkspace: vi.fn(), getMe: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ api: mocks }));
vi.mock("@/lib/auth-client", () => ({ hasActiveSession: async () => true }));
vi.mock("@/lib/tenant", () => ({ resolveHostContext: () => ({ mode: "tenant", slug: "starship" }) }));
const { Through } = vi.hoisted(() => ({ Through: ({ children }: { children: unknown }) => children as never }));
vi.mock("@/components/chat/chat-realtime-provider", () => ({ ChatRealtimeProvider: Through }));
vi.mock("@/components/notifications/notification-provider", () => ({ NotificationProvider: Through }));
vi.mock("@/components/uploads/uploads-provider", () => ({ UploadsProvider: Through }));

const readPage = vi.fn(async () => "page");
function Page() {
  useQuery({ queryKey: ["some-screen"], queryFn: readPage });
  return <p>{useWorkspaceSession()?.currentWorkspace?.workspace.status}</p>;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("an open page and a lock", () => {
  it("hears of it within seconds and reads its screens again", async () => {
    vi.useFakeTimers();
    mocks.getMe.mockResolvedValue({});
    mocks.getCurrentWorkspace.mockResolvedValue({ workspace: { status: "active" }, actor: { role: "editor" } });
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    render(
      <QueryClientProvider client={client}>
        <StaffProviders>
          <Page />
        </StaffProviders>
      </QueryClientProvider>,
    );
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByText("active")).toBeDefined();
    expect(readPage).toHaveBeenCalledTimes(1);

    mocks.getCurrentWorkspace.mockResolvedValue({ workspace: { status: "read_only" }, actor: { role: "editor" } });
    await act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS + 100));
    expect(screen.getByText("read_only")).toBeDefined();
    expect(readPage).toHaveBeenCalledTimes(2);
    expect(STATE_POLL_MS).toBeLessThanOrEqual(15_000);
  });
});

describe("an open page nobody is looking at", () => {
  const hide = (hidden: boolean) => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(hidden ? "hidden" : "visible");
    window.dispatchEvent(new Event("visibilitychange"));
  };

  it("does not ask while hidden, nor once it is closed", async () => {
    vi.useFakeTimers();
    mocks.getMe.mockResolvedValue({});
    mocks.getCurrentWorkspace.mockClear().mockResolvedValue({ workspace: { status: "active" }, actor: { role: "editor" } });
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <StaffProviders>
          <Page />
        </StaffProviders>
      </QueryClientProvider>,
    );
    await act(() => vi.advanceTimersByTimeAsync(100));

    act(() => hide(true));
    mocks.getCurrentWorkspace.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS * 6));
    expect(mocks.getCurrentWorkspace).not.toHaveBeenCalled();

    act(() => hide(false));
    await act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS + 100));
    expect(mocks.getCurrentWorkspace).toHaveBeenCalled();

    view.unmount();
    mocks.getCurrentWorkspace.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS * 6));
    expect(mocks.getCurrentWorkspace).not.toHaveBeenCalled();
  });
});
