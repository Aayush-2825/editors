/** B7f: a portal page open when the studio is locked is told so and opened afresh. */
import * as React from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PortalFrame } from "@/components/portal/portal-frame";
import { STATE_POLL_MS } from "@/lib/state-poll";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ getPortalContext: vi.fn(), getMe: vi.fn() }));
const session = vi.hoisted(() => vi.fn(async () => ({ data: { user: { id: "u1" } }, error: null })));
vi.mock("@/lib/api-client", () => ({ api: mocks }));
vi.mock("@/lib/auth-client", () => ({ authClient: { getSession: session } }));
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
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("portal shell", () => {
  it("reads the status again and opens the page afresh when it changes", async () => {
    vi.useFakeTimers();
    mocks.getMe.mockResolvedValue({ user: { id: "u1", name: "Client" } });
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

  const open = async (child: React.ReactNode) => {
    vi.useFakeTimers();
    mocks.getMe.mockResolvedValue({ user: { id: "u1", name: "Client" } });
    mocks.getPortalContext.mockResolvedValue({ workspace: { status: "active" } });
    const view = renderWithTooltips(<PortalFrame>{child}</PortalFrame>);
    await act(() => vi.advanceTimersByTimeAsync(100));
    return view;
  };
  const tick = (times = 1) => act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS * times + 100));
  const move = async (status: string) => {
    mocks.getPortalContext.mockResolvedValue({ workspace: { status } });
    await tick();
    expect(screen.getByText(status)).toBeDefined();
  };

  it("keeps a half-written note while a payment is only overdue", async () => {
    await open(<input aria-label="Note" />);
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "half a thought" } });
    for (const status of ["past_due", "active"]) {
      await move(status);
      expect(screen.getByLabelText<HTMLInputElement>("Note").value).toBe("half a thought");
    }
  });

  it("asks one thing on each turn of the poll", async () => {
    await open(<Page />);
    mocks.getMe.mockClear();
    mocks.getPortalContext.mockClear();
    session.mockClear();
    await tick(3);
    expect(mocks.getPortalContext).toHaveBeenCalledTimes(3);
    expect(mocks.getMe).not.toHaveBeenCalled();
    expect(session).not.toHaveBeenCalled();
  });

  it("asks nothing while the tab is hidden", async () => {
    await open(<Page />);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void window.dispatchEvent(new Event("visibilitychange")));
    mocks.getPortalContext.mockClear();
    await tick(6);
    expect(mocks.getPortalContext).not.toHaveBeenCalled();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    act(() => void window.dispatchEvent(new Event("visibilitychange")));
  });
});
