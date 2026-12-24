/** P3-B1 Low A: the portal's shell asks again who is signed in when the first answer was lost. */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortalFrame } from "@/components/portal/portal-frame";
import { STATE_POLL_MS } from "@/lib/state-poll";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ getPortalContext: vi.fn(), getMe: vi.fn() }));
const session = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-client", () => ({ api: mocks }));
// `hasActiveSession` as it is: it cannot tell a failed read from nobody.
vi.mock("@/lib/auth-client", () => ({
  authClient: { getSession: session },
  hasActiveSession: async () => Boolean((await session()).data?.user.id),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: vi.fn() }) }));

const SIGNED_IN = { data: { user: { id: "u1" } }, error: null };
const TRYING = "Your account details have not loaded yet. Trying again.";
const tick = (times = 1) => act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS * times));
const open = async () => {
  const view = renderWithTooltips(<PortalFrame>The page</PortalFrame>);
  await act(() => vi.advanceTimersByTimeAsync(100));
  return view;
};
const see = (state: "visible" | "hidden") => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  act(() => void window.dispatchEvent(new Event("visibilitychange")));
};

beforeEach(() => {
  vi.useFakeTimers();
  session.mockReset().mockResolvedValue(SIGNED_IN);
  mocks.getMe.mockReset().mockRejectedValue(new TypeError("Failed to fetch"));
  mocks.getPortalContext.mockReset().mockResolvedValue({ workspace: { name: "Studio North", status: "active" } });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a portal shell whose first read failed", () => {
  it("asks every ten seconds until the first success, and then no more", async () => {
    await open();
    expect(mocks.getMe).toHaveBeenCalledTimes(1);
    await tick(2);
    expect(mocks.getMe).toHaveBeenCalledTimes(3);
    expect(mocks.getPortalContext).not.toHaveBeenCalled();

    mocks.getMe.mockResolvedValue({ user: { name: "Nadia", email: "n@x.test" } });
    await tick();
    expect(mocks.getMe).toHaveBeenCalledTimes(4);
    expect(screen.getByText("Studio North")).toBeDefined();
    await tick(6);
    expect(mocks.getMe).toHaveBeenCalledTimes(4);
  });

  it("says so calmly above the page, which stays", async () => {
    await open();
    expect(screen.getByRole("status").textContent).toBe(TRYING);
    expect(screen.getByText("The page")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
    mocks.getMe.mockResolvedValue({ user: { name: "Nadia", email: "n@x.test" } });
    await tick();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("The page")).toBeDefined();
  });

  it("asks again too when it was the session that could not be read", async () => {
    session.mockResolvedValueOnce({ data: null, error: { status: 503, statusText: "Service Unavailable" } });
    mocks.getMe.mockResolvedValue({ user: { name: "Nadia", email: "n@x.test" } });
    await open();
    expect(mocks.getMe).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe(TRYING);
    await tick();
    expect(screen.getByText("Studio North")).toBeDefined();
  });

  it("keeps the same line while it is asking again", async () => {
    await open();
    const line = screen.getByRole("status");
    let fail!: (reason: Error) => void;
    mocks.getMe.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
    await tick();
    expect(mocks.getMe).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("status")).toBe(line);
    await act(async () => fail(new TypeError("Failed to fetch")));
    expect(screen.queryByRole("status")).toBe(line);
  });

  it("asks nothing while the tab is hidden, and goes on when it is seen again", async () => {
    await open();
    await tick();
    expect(mocks.getMe).toHaveBeenCalledTimes(2);
    see("hidden");
    await tick(6);
    expect(mocks.getMe).toHaveBeenCalledTimes(2);
    see("visible");
    await act(() => vi.advanceTimersByTimeAsync(0));
    mocks.getMe.mockClear();
    await tick(3);
    expect(mocks.getMe).toHaveBeenCalledTimes(3);
  });

  it("stops when the page is left", async () => {
    const { unmount } = await open();
    await tick();
    expect(mocks.getMe).toHaveBeenCalledTimes(2);
    unmount();
    await tick(6);
    expect(mocks.getMe).toHaveBeenCalledTimes(2);
  });
});

describe("a portal shell with nobody signed in", () => {
  it("reads the session once, and says nothing", async () => {
    session.mockResolvedValue({ data: null, error: null });
    await open();
    await tick(6);
    expect(session).toHaveBeenCalledTimes(1);
    expect(mocks.getMe).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("The page")).toBeDefined();
  });

  it("asks once when a session it still has is refused, and says nothing", async () => {
    mocks.getMe.mockRejectedValue(Object.assign(new Error("server words"), { status: 401 }));
    await open();
    await tick(6);
    expect(mocks.getMe).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("The page")).toBeDefined();
  });

  it("stops, and takes the line away, when a later answer is a refusal", async () => {
    await open();
    expect(screen.getByRole("status")).toBeDefined();
    mocks.getMe.mockRejectedValue(Object.assign(new Error("server words"), { status: 401 }));
    await tick(6);
    expect(mocks.getMe).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
