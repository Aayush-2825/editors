/** The task panel of the real page in the real shell, where it lies over the page: below 1280px. */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TasksPage } from "@/components/tasks/tasks-page";
import { renderWithTooltips } from "./render";
import { serveViews } from "./saved-views";

const mocks = vi.hoisted(() => ({
  api: {
    getCurrentWorkspace: vi.fn(),
    getKanbanBoard: vi.fn(),
    listWorkflowStatuses: vi.fn(),
    listProjects: vi.fn(),
    listMembers: vi.fn(),
  },
  request: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiRequest: mocks.request, api: { ...actual.api, ...mocks.api } };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/tasks",
}));
vi.mock("@/lib/auth-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-client")>()),
  hasActiveSession: () => Promise.resolve(false),
}));
vi.mock("@/components/providers", () => ({
  useWorkspaceSession: () => ({
    me: null,
    currentWorkspace: {
      workspace: { name: "Studio", status: "active" },
      actor: { name: "Maya", email: "maya@studio.test", role: "project_manager" },
      _perm: { actions: ["view_studio"] },
    },
  }),
}));
vi.mock("@/components/notifications/notification-provider", () => ({ useWorkspaceNotifications: () => ({ unreadCount: 0 }) }));

const STATUS = { id: "todo", label: "To do", color: "#888888", systemCategory: "backlog", isDefault: true };
const task = (id: string, title: string) => ({
  id,
  title,
  projectId: "p1",
  projectName: "Brand film",
  description: null,
  statusId: "todo",
  statusLabel: "To do",
  statusColor: "#888888",
  systemCategory: "backlog",
  assigneeId: null,
  assigneeName: null,
  priority: "medium",
  dueAt: null,
  rowVersion: 1,
  _perm: { actions: ["view", "update"] },
});

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.request.mockImplementation(async (path: string, init?: RequestInit) =>
    path.includes("/view-preferences/") ? serveViews({})(path, init) : { comments: [], files: [], nextCursor: null },
  );
  const { api } = mocks;
  api.getCurrentWorkspace.mockResolvedValue({ workspace: { name: "Studio" }, actor: {}, _perm: { actions: ["view_studio"] } });
  const tasks = [task("a", "Cut the hero"), task("b", "Grade the teaser")];
  api.getKanbanBoard.mockResolvedValue({ statuses: [STATUS], columns: { todo: { tasks, totalCount: 2, hasMore: false } } });
  api.listWorkflowStatuses.mockResolvedValue({ statuses: [STATUS] });
  api.listProjects.mockResolvedValue({ projects: [], nextCursor: null, _perm: { actions: [] } });
  api.listMembers.mockResolvedValue({ members: [], nextCursor: null });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: 1024 >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

const card = (title: string) => screen.findByRole("button", { name: new RegExp(`^${title}`) });
const choose = async (title: string) => {
  const opener = await card(title);
  opener.focus();
  fireEvent.click(opener);
  const dialog = await screen.findByRole("dialog", { name: "Details" });
  expect(within(dialog).getByDisplayValue(title)).toBeTruthy();
};

describe.each([
  ["Escape", () => fireEvent.keyDown(document.activeElement!, { key: "Escape" })],
  ["Close", () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }))],
  [
    "a tap outside",
    async () => {
      // Radix listens for it from the next tick on.
      await new Promise((resolve) => setTimeout(resolve));
      const scrim = document.querySelector(".bg-scrim")!;
      fireEvent.pointerDown(scrim, { button: 0, pointerType: "mouse" });
      fireEvent.click(scrim);
    },
  ],
])("a task put away with %s", (_name, dismiss) => {
  it.each([
    ["another task", "Grade the teaser"],
    ["the same task", "Cut the hero"],
  ])("lets go of it, gives the focus back, and %s opens", async (_which, next) => {
    const onUrlUpdate = vi.fn();
    renderWithTooltips(
      <NuqsTestingAdapter onUrlUpdate={onUrlUpdate} hasMemory>
        <TasksPage />
      </NuqsTestingAdapter>,
    );
    await choose("Cut the hero");
    await waitFor(() => expect(onUrlUpdate.mock.lastCall![0].searchParams.get("task")).toBe("a"));
    await dismiss();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(onUrlUpdate.mock.lastCall![0].searchParams.get("task")).toBeNull());
    const opener = await card("Cut the hero");
    await waitFor(() => expect(document.activeElement).toBe(opener));
    await choose(next);
  });
});
