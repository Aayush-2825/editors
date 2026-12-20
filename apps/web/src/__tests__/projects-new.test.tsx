import * as React from "react";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A tiny stand-in for the URL: replace() and the rail's "+ New" link both change it. */
const url = {
  search: "new=1",
  listeners: new Set<() => void>(),
  set(next: string) {
    url.search = next;
    url.listeners.forEach((l) => l());
  },
};
const replace = vi.fn((href: string) => url.set(href.split("?")[1] ?? ""));

vi.mock("next/navigation", () => ({
  useSearchParams: () =>
    new URLSearchParams(
      React.useSyncExternalStore(
        (cb) => {
          url.listeners.add(cb);
          return () => url.listeners.delete(cb);
        },
        () => url.search,
        () => url.search,
      ),
    ),
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => "/projects",
}));

vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/notifications/notification-provider", () => ({
  useWorkspaceNotifications: () => ({ notifications: [], unreadCount: 0, markRead: vi.fn(), markAllRead: vi.fn() }),
}));

vi.mock("@/lib/api-client", () => ({
  ApiClientError: class ApiClientError extends Error {},
  api: {
    listProjectAccessRequests: vi.fn().mockResolvedValue({ requests: [] }),
    getCurrentWorkspace: vi.fn().mockResolvedValue({
      workspace: { id: "w", name: "W", status: "active" },
      actor: { name: "A", email: "a@x.test", role: "agency_owner", isPlatformAdmin: false },
      allowedProjectIds: [],
      _perm: { actions: [] },
    }),
    listProjects: vi.fn().mockResolvedValue({ projects: [], _perm: { actions: ["manage_projects"] } }),
    getKanbanBoard: vi.fn().mockResolvedValue({ statuses: [], columns: {} }),
    listTasks: vi.fn().mockResolvedValue({ tasks: [], nextCursor: null, hasMore: false }),
    listClients: vi.fn().mockResolvedValue({ clients: [] }),
    listMembers: vi.fn().mockResolvedValue({ members: [] }),
    createProject: vi.fn(),
  },
}));

import { ProjectsDirectoryClient } from "@/components/projects/projects-directory-client";
import { renderWithTooltips } from "./render";

beforeEach(() => {
  url.search = "new=1";
  replace.mockClear();
});
afterEach(cleanup);

const dialog = () => screen.queryByRole("dialog", { name: "New project" });

describe("+ New > New project", () => {
  it("opens from ?new=1, clears the param when it closes, and opens again on the next + New", async () => {
    renderWithTooltips(<ProjectsDirectoryClient />);
    await waitFor(() => expect(dialog()).not.toBeNull());

    screen.getByRole("button", { name: "Cancel" }).click();
    await waitFor(() => expect(dialog()).toBeNull());
    expect(replace).toHaveBeenCalledWith("/projects");
    expect(url.search).toBe("");

    act(() => url.set("new=1"));
    await waitFor(() => expect(dialog()).not.toBeNull());
  });
});
