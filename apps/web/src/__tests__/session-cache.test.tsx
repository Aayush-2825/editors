// @vitest-environment-options {"url": "http://studio-a.localhost:3000"}
/**
 * Nothing one user loaded may be shown to the next one in the same tab: not the
 * query cache, not root-level lists, not anything stored in the browser.
 */
import * as React from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatRealtime } from "@/components/chat/chat-realtime-provider";
import { BaseProviders } from "@/components/base-providers";
import { StaffProviders, useWorkspaceSession } from "@/components/providers";
import { useWorkspaceNotifications } from "@/components/notifications/notification-provider";
import { VersionPage } from "@/components/review/version-page";
import { api } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";

/** A fake server, installed before the clients are created: they keep their `fetch`. */
const server = vi.hoisted(() => {
  const state = { user: "maya" as string | null, hold: false, expired: false, versionRequests: 0 };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const version = {
    id: "v2", assetId: "d1", versionNumber: 2, fileSizeBytes: 1, durationMs: 1000, fps: 25, fpsNum: 25,
    fpsDen: 1, durationFrames: 100, width: 16, height: 9, transcodeStatus: "ready", transcodeError: null,
    isClientVisible: false, createdById: "u1", createdAt: "2026-12-01T00:00:00Z",
  };
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://studio-a.localhost:3000");
    if (url.pathname.startsWith("/api/auth/")) {
      if (url.pathname.endsWith("/sign-out")) state.user = null;
      if (url.pathname.endsWith("/sign-in/email")) state.user = "priya";
      return json(
        url.pathname.endsWith("/get-session")
          ? state.user && { user: { id: state.user }, session: {} }
          : { success: true, user: { id: state.user }, token: "t" },
      );
    }
    if (url.pathname.endsWith("/videos/versions/v2")) state.versionRequests += 1;
    if (url.pathname.endsWith("/guest")) return json({ authenticated: true, guest: {} });
    if (!state.user || state.expired) return json({ code: "UNAUTHORIZED" }, 401);
    if (state.hold) return new Promise<Response>(() => {});
    if (url.pathname.endsWith("/videos/versions/v2/comments")) {
      return json({
        comments: [
          {
            id: "c1", versionId: "v2", parentId: null, authorDisplayName: "Maya", timestampMs: 0,
            frameNumber: 0, body: "Team secret", visibility: "internal", resolvedAt: null,
            createdAt: "2026-12-01T00:00:00Z", _perm: { actions: ["view"] },
          },
        ],
        nextCursor: null,
      });
    }
    if (url.pathname.endsWith("/videos/versions/v2")) {
      return json({
        asset: { id: "d1", projectId: "p1", title: "Launch teaser", _perm: { actions: ["view"] } },
        version: { ...version, _perm: { actions: ["view"] } },
        versions: [version],
        posterUrl: null,
        annotations: [],
        openRequest: null,
        decisions: [],
      });
    }
    if (url.pathname.endsWith("/notifications")) {
      return json({ notifications: [{ id: "n1" }], unreadCount: 1 });
    }
    if (url.pathname.endsWith("/workspace/current")) {
      return json({
        workspace: { id: "w1", name: "Studio", slug: "studio-a", status: "active" },
        actor: { userId: state.user, role: "project_manager", name: state.user, email: `${state.user}@x.test` },
      });
    }
    return json({ user: { id: state.user }, memberships: [] });
  };
  return state;
});

const sockets = vi.hoisted(() => ({ handlers: new Map<string, (payload: unknown) => void>() }));
vi.mock("socket.io-client", () => ({
  io: () => ({
    on: (event: string, handler: (payload: unknown) => void) => void sockets.handlers.set(event, handler),
    off() {}, emit() {}, disconnect() {}, removeAllListeners() {}, connected: false,
  }),
}));
vi.mock("hls.js", () => ({ default: { isSupported: () => false } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
// In place of the shell, with the one thing a page takes from it.
vi.mock("@/components/studio/app-studio-frame", async () => {
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  return { AppStudioFrame: ({ children }: { children: React.ReactNode }) => <TooltipProvider>{children}</TooltipProvider> };
});

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globalThis.matchMedia ??= ((query: string) => ({
    matches: false, media: query, addEventListener() {}, removeEventListener() {},
  })) as unknown as typeof matchMedia;
  HTMLMediaElement.prototype.pause = () => {};
});
beforeEach(() => Object.assign(server, { user: "maya", hold: false, expired: false, versionRequests: 0 }));
afterEach(cleanup);

/** What a page of the studio is wrapped in. */
const AppProviders = ({ children }: { children: React.ReactNode }) => (
  <BaseProviders>
    <StaffProviders>{children}</StaffProviders>
  </BaseProviders>
);

let client: QueryClient;
const keep = (value: QueryClient) => {
  client = value;
};
function Probe() {
  const value = useQueryClient();
  React.useEffect(() => keep(value), [value]);
  return null;
}
const app = (page: boolean) => (
  <AppProviders>
    <Probe />
    {page ? (
      <NuqsTestingAdapter>
        <VersionPage projectId="p1" versionId="v2" />
      </NuqsTestingAdapter>
    ) : null}
  </AppProviders>
);
const cached = () =>
  client.getQueryCache().findAll({ queryKey: ["version"] }).filter((q) => q.state.data !== undefined);

/** Loads the page as Maya, then leaves it, so the data is only in the cache. */
async function visited() {
  const view = render(app(true));
  await screen.findByText("Team secret");
  view.rerender(app(false));
  // The version and its comments.
  expect(cached()).toHaveLength(2);
  return view;
}

/** Opens the page again and notes whether the old text was ever in the document. */
async function revisit(view: ReturnType<typeof render>) {
  server.hold = true;
  let seen = false;
  const observer = new MutationObserver(() => {
    seen ||= document.body.textContent!.includes("Team secret");
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  view.rerender(app(true));
  await act(async () => {});
  observer.disconnect();
  expect(seen).toBe(false);
  expect(screen.queryByText("Team secret")).toBeNull();
}

describe("the query cache at a session boundary", () => {
  it("is empty as soon as sign-out returns, and stays so for the next user", async () => {
    const view = await visited();
    await act(() => authClient.signOut());
    expect(cached()).toHaveLength(0);
    await act(() => authClient.signIn.email({ email: "priya@x.test", password: "not-a-real-password" }));
    expect(cached()).toHaveLength(0);
    await revisit(view);
  });

  it("is emptied by a sign-in over a live session", async () => {
    const view = await visited();
    await act(() => authClient.signIn.email({ email: "priya@x.test", password: "not-a-real-password" }));
    expect(cached()).toHaveLength(0);
    await revisit(view);
  });

  it("is emptied by a request for another workspace", async () => {
    const view = await visited();
    await act(async () => void (await api.getCurrentWorkspace("studio-a")));
    expect(cached()).toHaveLength(2);
    server.hold = true;
    act(() => void api.getCurrentWorkspace("studio-b"));
    expect(cached()).toHaveLength(0);
    await revisit(view);
  });

  it("is emptied by any 401 from the API", async () => {
    const view = await visited();
    server.expired = true;
    await act(() => api.getMe().catch(() => undefined));
    expect(cached()).toHaveLength(0);
    await revisit(view);
  });
});

const BOUNDARIES = {
  auth: async () => {
    await authClient.signOut();
  },
  workspace: async () => {
    await api.getCurrentWorkspace("studio-a");
    server.hold = true;
    void api.getCurrentWorkspace("studio-b");
  },
  unauthorized: async () => {
    server.expired = true;
    await api.getMe().catch(() => undefined);
  },
};

describe.each(Object.entries(BOUNDARIES))("a query in progress at the %s boundary", (_name, cross) => {
  /** A mounted query whose first request is answered only when the test says. */
  async function slow(queryFn: () => Promise<string>) {
    function Slow() {
      useQuery({ queryKey: ["slow"], queryFn, retry: false });
      return null;
    }
    render(
      <AppProviders>
        <Probe />
        <Slow />
      </AppProviders>,
    );
    await act(async () => {});
  }

  it("never puts its late answer in the cache", async () => {
    let answer!: (value: string) => void;
    const queryFn = vi
      .fn<() => Promise<string>>(() => new Promise<string>(() => {}))
      .mockImplementationOnce(() => new Promise<string>((resolve) => (answer = resolve)));
    await slow(queryFn);
    await act(() => cross());
    await act(async () => answer("old answer"));
    expect(client.getQueryData(["slow"])).toBeUndefined();
  });

  it("does not keep an error from before", async () => {
    const queryFn = vi
      .fn<() => Promise<string>>(() => new Promise<string>(() => {}))
      .mockImplementationOnce(() => Promise.reject(new Error("old failure")));
    await slow(queryFn);
    await waitFor(() => expect(client.getQueryState(["slow"])?.status).toBe("error"));
    await act(() => cross());
    expect(client.getQueryState(["slow"])?.error ?? null).toBeNull();
  });
});

describe("boundaries raised outside the auth endpoints", () => {
  it("empties the cache when a guest session starts", async () => {
    await visited();
    await act(async () => void (await api.createGuestSession("tok", { name: "Gu", email: "g@x.test" })));
    expect(cached()).toHaveLength(0);
  });
});

describe("a 401 on a mounted page", () => {
  it("ends in the error state, without refetching for ever", async () => {
    server.expired = true;
    render(app(true));
    // Past react-query's one retry, a second after the first refusal.
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy(), { timeout: 4000 });
    expect(server.versionRequests).toBeLessThanOrEqual(4);
  });
});

describe("root-level state at a boundary", () => {
  it("forgets the signed-in user in the session context", async () => {
    let name: string | undefined;
    const note = (value: string | undefined) => {
      name = value;
    };
    function Who() {
      const value = useWorkspaceSession()?.currentWorkspace?.actor.name;
      React.useEffect(() => note(value), [value]);
      return null;
    }
    render(
      <AppProviders>
        <Who />
      </AppProviders>,
    );
    await waitFor(() => expect(name).toBe("maya"));
    await act(() => authClient.signOut());
    expect(name).toBeUndefined();
  });

  it("stops the notification spinner and ignores what the old socket still sends", async () => {
    let state = { count: -1, loading: false };
    let refresh!: () => Promise<void>;
    let socket: unknown;
    const note = (next: typeof state, again: () => Promise<void>, current: unknown) => {
      state = next;
      refresh = again;
      socket = current;
    };
    function Bell() {
      const { notifications, isLoading, refresh: again } = useWorkspaceNotifications();
      const { socket: current } = useChatRealtime();
      React.useEffect(() => note({ count: notifications.length, loading: isLoading }, again, current));
      return null;
    }
    render(
      <AppProviders>
        <Bell />
      </AppProviders>,
    );
    await waitFor(() => expect(state.count).toBe(1));
    await waitFor(() => expect(socket).not.toBeNull());
    const late = sockets.handlers.get("notification:new")!;
    server.hold = true;
    act(() => void refresh());
    expect(state.loading).toBe(true);
    await act(() => authClient.signOut());
    expect(state).toEqual({ count: 0, loading: false });
    expect(socket).toBeNull();
    act(() => late({ id: "n9" }));
    expect(state.count).toBe(0);
  });

  it("removes stored email keys as soon as the app mounts", () => {
    window.localStorage.setItem("codec.rail.pinned.maya@x.test", "1");
    render(app(false));
    expect(Object.keys(window.localStorage)).not.toContain("codec.rail.pinned.maya@x.test");
  });
});

describe("other state that names a user", () => {
  it("drops the notification list at sign-out", async () => {
    let count = -1;
    const note = (length: number) => {
      count = length;
    };
    function Bell() {
      const { length } = useWorkspaceNotifications().notifications;
      React.useEffect(() => note(length), [length]);
      return null;
    }
    render(
      <AppProviders>
        <Bell />
      </AppProviders>,
    );
    await waitFor(() => expect(count).toBe(1));
    server.hold = true;
    await act(() => authClient.signOut());
    expect(count).toBe(0);
  });

  it("removes stored keys that carry an email address", async () => {
    window.localStorage.setItem("codec.rail.pinned.maya@x.test", "1");
    window.localStorage.setItem("codec.rail.pinned.u1", "1");
    render(app(false));
    await act(() => authClient.signOut());
    expect(Object.keys(window.localStorage)).not.toContain("codec.rail.pinned.maya@x.test");
    expect(window.localStorage.getItem("codec.rail.pinned.u1")).toBe("1");
  });
});
