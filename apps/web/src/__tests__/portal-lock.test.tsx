/** B7f: a portal page open when the studio is locked is told so and opened afresh. */
import * as React from "react";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PortalFrame } from "@/components/portal/portal-frame";
import { STATE_POLL_MS } from "@/lib/state-poll";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ getPortalContext: vi.fn(), getMe: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ api: mocks }));
vi.mock("@/lib/auth-client", () => ({ hasActiveSession: async () => true }));
vi.mock("@/components/shell/client-portal-shell", () => ({
  ClientPortalShell: ({ workspaceStatus, children }: { workspaceStatus?: string; children: React.ReactNode }) => (
    <>
      <p>{workspaceStatus}</p>
      {children}
    </>
  ),
}));

const opened = vi.fn();
function Page() {
  React.useEffect(() => void opened(), []);
  return null;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("portal shell", () => {
  it("reads the status again and opens the page afresh when it changes", async () => {
    vi.useFakeTimers();
    mocks.getMe.mockResolvedValue({ user: null });
    mocks.getPortalContext.mockResolvedValue({ workspace: { status: "active" } });
    renderWithTooltips(
      <PortalFrame>
        <Page />
      </PortalFrame>,
    );
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByText("active")).toBeDefined();
    expect(opened).toHaveBeenCalledTimes(1);

    mocks.getPortalContext.mockResolvedValue({ workspace: { status: "read_only" } });
    await act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS + 100));
    expect(screen.getByText("read_only")).toBeDefined();
    expect(opened).toHaveBeenCalledTimes(2);
  });
});
