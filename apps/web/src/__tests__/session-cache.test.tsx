// @vitest-environment-options {"url": "http://studio-a.localhost:3000"}
/**
 * Nothing one user loaded may be shown to the next one in the same tab: not the
 * query cache, not root-level lists, not anything stored in the browser.
 */
import * as React from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "@/components/providers";
import { useWorkspaceNotifications } from "@/components/notifications/notification-provider";
import { VersionPage } from "@/components/review/version-page";
import { api } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";

/** A fake server, installed before the clients are created: they keep their `fetch`. */
const server = vi.hoisted(() => {
  const state = { user: "maya" as string | null, hold: false, expired: false };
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
    if (!state.user || state.expired) return json({ code: "UNAUTHORIZED" }, 401);
    if (state.hold) return new Promise<Response>(() => {});
    if (url.pathname.endsWith("/videos/versions/v2")) {
      return json({
        asset: { id: "d1", projectId: "p1", title: "Launch teaser", _perm: { actions: ["view"] } },
        version: { ...version, _perm: { actions: ["view"] } },
        versions: [version],
        posterUrl: null,
        comments: [
          {
            id: "c1", versionId: "v2", parentId: null, authorDisplayName: "Maya", timestampMs: 0,
            frameNumber: 0, body: "Team secret", visibility: "internal", resolvedAt: null,
            createdAt: "2026-12-01T00:00:00Z", _perm: { actions: ["view"] },
          },
        ],
        annotations: [],
        openRequest: null,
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

vi.mock("socket.io-client", () => ({
  io: () => ({ on() {}, off() {}, emit() {}, disconnect() {}, removeAllListeners() {}, connected: false }),
}));
vi.mock("hls.js", () => ({ default: { isSupported: () => false } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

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
beforeEach(() => Object.assign(server, { user: "maya", hold: false, expired: false }));
afterEach(cleanup);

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
  expect(cached()).toHaveLength(1);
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
    expect(cached()).toHaveLength(1);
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
