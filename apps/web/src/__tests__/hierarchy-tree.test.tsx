/** The left tree, the breadcrumbs and moving by drag (FOLDERS-V2-AND-HIERARCHY-PLAN §13 and §14). */
import * as React from "react";
import { cleanup, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NodesPage } from "@/components/hierarchy/nodes-page";
import { ClientsPage } from "@/components/hierarchy/clients-page";
import { ProjectsShell } from "@/components/hierarchy/projects-shell";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";
import { serveViews, type SavedViews } from "./saved-views";

const mocks = vi.hoisted(() => ({
  api: {
    getCurrentWorkspace: vi.fn(),
    listHierarchyClients: vi.fn(),
    listHierarchyNodes: vi.fn(),
    placeProject: vi.fn(),
    moveContainer: vi.fn(),
    listProjects: vi.fn(),
    listProjectAccessRequests: vi.fn(),
  },
  toast: vi.fn(),
  request: vi.fn(),
}));
/** What the person chose before, by list. */
let saved: SavedViews;

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiRequest: mocks.request, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/lib/auth-client", () => ({ authClient: {}, hasActiveSession: async () => false }));
vi.mock("@/components/notifications/notification-provider", () => ({
  useWorkspaceNotifications: () => ({ unreadCount: 0 }),
}));
vi.mock("next/navigation", () => {
  const router = { push: vi.fn(), replace: vi.fn() };
  return { useRouter: () => router, usePathname: () => "/projects/folders/spring" };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.toast }) }));

const EDIT = { actions: ["view", "update", "delete"] };
const folder = (id: string, name: string, containers = 0, projects = 0) => ({
  nodeType: "container",
  id,
  name,
  counts: { containers, projects },
  rowVersion: 4,
  _perm: EDIT,
});
const project = (id: string, name: string) => ({
  nodeType: "production",
  id,
  name,
  status: "active",
  dueAt: null,
  counts: { videos: 2 },
  _perm: EDIT,
});
const ACME = { nodeType: "client", id: "acme", name: "Acme" };
const SPRING = { nodeType: "container", id: "spring", name: "Spring launch" };
const TEASERS = { nodeType: "container", id: "teasers", name: "Teasers" };
const DEEP = { nodeType: "container", id: "deep", name: "Deep" };
const LEVELS: Record<string, object> = {
  acme: { path: [ACME], containers: [folder("spring", "Spring launch", 1, 1), folder("autumn", "Autumn")], projects: [] },
  spring: { path: [ACME, SPRING], containers: [folder("teasers", "Teasers", 1)], projects: [project("p1", "Brand film")] },
  teasers: { path: [ACME, SPRING, TEASERS], containers: [folder("deep", "Deep")], projects: [] },
  deep: { path: [ACME, SPRING, TEASERS, DEEP], containers: [], projects: [] },
  beta: { path: [{ nodeType: "client", id: "beta", name: "Beta" }], containers: [folder("other", "Other")], projects: [] },
};
const asked = () => mocks.api.listHierarchyNodes.mock.calls.map(([query]) => query.clientId ?? query.parentId);

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
});
afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  saved = {};
  mocks.request.mockImplementation((path: string, init?: RequestInit) => serveViews(saved)(path, init));
  window.localStorage.clear();
  mocks.api.getCurrentWorkspace.mockResolvedValue({
    workspace: { id: "w", name: "Starship", status: "active" },
    actor: { name: "A", email: "a@x.test", role: "producer_pm" },
    _perm: { actions: ["view_studio", "manage_projects"] },
  });
  mocks.api.listProjectAccessRequests.mockResolvedValue({ requests: [], nextCursor: null });
  mocks.api.listProjects.mockResolvedValue({ projects: [], nextCursor: null, _perm: { actions: [] } });
  mocks.api.listHierarchyClients.mockResolvedValue({
    clients: ["acme", "beta"].map((id) => ({
      id,
      name: id === "acme" ? "Acme" : "Beta",
      counts: { projects: 1 },
      _perm: { actions: ["view"] },
    })),
    unassigned: null,
    nextCursor: null,
  });
  mocks.api.listHierarchyNodes.mockImplementation(async (query: { clientId?: string; parentId?: string }) => ({
    ...LEVELS[(query.clientId ?? query.parentId)!],
    nextCursor: null,
  }));
});

const view = (page: React.ReactNode, search = "") =>
  renderWithTooltips(
    <NuqsTestingAdapter searchParams={search}>
      <ProjectsShell>{page}</ProjectsShell>
    </NuqsTestingAdapter>,
  );
const spring = <NodesPage place={{ parentId: "spring" }} />;
const tree = () => screen.findByRole("tree", { name: "Projects" });
const rowOf = async (name: string) => within(await tree()).findByRole("treeitem", { name });

/** jsdom has no DataTransfer. */
function drag(from: HTMLElement, to: HTMLElement) {
  const dataTransfer = { setData() {}, types: [], files: [], items: [], effectAllowed: "", dropEffect: "" };
  fireEvent.dragStart(from, { dataTransfer });
  const over = createEvent.dragOver(to, { dataTransfer });
  fireEvent(to, over);
  if (over.defaultPrevented) fireEvent.drop(to, { dataTransfer });
  fireEvent.dragEnd(from, { dataTransfer });
  return over.defaultPrevented;
}

describe("the tree", () => {
  it("opens to where the page is and marks it", async () => {
    view(spring);
    expect((await rowOf("Spring launch")).getAttribute("aria-current")).toBe("page");
    expect((await rowOf("Acme")).getAttribute("aria-expanded")).toBe("true");
    expect((await rowOf("Beta")).getAttribute("aria-expanded")).toBe("false");
  });

  it("reads a level when it is opened, and not before", async () => {
    view(spring);
    await rowOf("Spring launch");
    expect(asked()).not.toContain("beta");
    fireEvent.keyDown(await rowOf("Beta"), { key: "ArrowRight" });
    expect((await rowOf("Other")).getAttribute("href")).toBe("/projects/folders/other");
    expect(asked().filter((id) => id === "beta")).toHaveLength(1);
  });

  it("moves by the arrows across what is open", async () => {
    view(spring);
    await rowOf("Spring launch");
    const acme = await rowOf("Acme");
    acme.focus();
    fireEvent.keyDown(acme, { key: "ArrowRight" });
    expect(document.activeElement).toBe(await rowOf("Spring launch"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(acme);
    fireEvent.keyDown(acme, { key: "ArrowLeft" });
    await waitFor(() => expect(within(screen.getByRole("tree")).queryByRole("treeitem", { name: "Spring launch" })).toBeNull());
  });

  it("leads to a level as the person last looked at folders, whatever this address says", async () => {
    saved = { clients: { lens: "list" }, containers: { lens: "grid" } };
    view(spring);
    expect((await rowOf("Autumn")).getAttribute("href")).toBe("/projects/folders/autumn");
    expect(screen.getByRole("button", { name: "Grid" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    await waitFor(() => expect(saved.containers).toEqual({ lens: "list" }));
    cleanup();
    view(spring, "?layout=grid");
    expect((await rowOf("Autumn")).getAttribute("href")).toBe("/projects/folders/autumn");
  });

  it("says when a level holds more than it shows", async () => {
    mocks.api.listHierarchyNodes.mockImplementation(async () => ({ ...LEVELS.acme, nextCursor: "next" }));
    view(<NodesPage place={{ clientId: "acme" }} />);
    fireEvent.keyDown(await rowOf("Acme"), { key: "ArrowRight" });
    expect((await rowOf("Show all")).getAttribute("href")).toBe("/projects/clients/acme");
  });

  it("can be put away, and stays so on every machine of this person", async () => {
    view(spring);
    await tree();
    const toggle = screen.getByRole("button", { name: "Hide the project tree" });
    fireEvent.click(toggle);
    expect(screen.queryByRole("tree")).toBeNull();
    await waitFor(() => expect(saved.tree).toEqual({ collapsed: true }));
    // It is of the person in this workspace: nothing of it stays in the browser.
    expect(Object.keys(window.localStorage)).toEqual([]);
    cleanup();
    view(spring);
    fireEvent.click(await screen.findByRole("button", { name: "Show the project tree" }));
    expect(await tree()).toBeTruthy();
    await waitFor(() => expect(saved.tree).toEqual({ collapsed: false }));
  });

  it("can be put away in a read-only workspace too, for the next time", async () => {
    mocks.api.getCurrentWorkspace.mockResolvedValue({
      workspace: { id: "w", name: "Starship", status: "read_only" },
      actor: { name: "A", email: "a@x.test", role: "producer_pm" },
      _perm: { actions: ["view_studio"], denied: { manage_projects: "read_only" } },
    });
    view(spring);
    await tree();
    fireEvent.click(screen.getByRole("button", { name: "Hide the project tree" }));
    await waitFor(() => expect(saved.tree).toEqual({ collapsed: true }));
    cleanup();
    view(spring);
    expect(await screen.findByRole("button", { name: "Show the project tree" })).toBeTruthy();
    expect(screen.queryByRole("tree")).toBeNull();
  });

  it("is not drawn before it is known whether it was put away", async () => {
    let answer = () => {};
    mocks.request.mockImplementation((path: string, init?: RequestInit) =>
      path.endsWith("/tree")
        ? new Promise((resolve) => (answer = () => resolve({ scope: "tree", prefs: { collapsed: true } })))
        : serveViews(saved)(path, init),
    );
    view(spring);
    await screen.findByRole("link", { name: /Brand film/ });
    expect(screen.queryByRole("tree")).toBeNull();
    expect(screen.queryByRole("button", { name: /the project tree/ })).toBeNull();
    answer();
    expect(await screen.findByRole("button", { name: "Show the project tree" })).toBeTruthy();
    expect(screen.queryByRole("tree")).toBeNull();
  });

  it("is a drawer on a narrow screen", async () => {
    view(spring);
    const inline = (await tree()).closest("aside")!;
    expect(inline.className).toContain("max-lg:hidden");
    fireEvent.click(screen.getByRole("button", { name: "Open the project tree" }));
    const drawer = await screen.findByRole("dialog", { name: "Projects" });
    expect(await within(drawer).findByRole("treeitem", { name: "Spring launch" })).toBeTruthy();
  });

  it("is not there at all for someone with nothing in it", async () => {
    mocks.api.getCurrentWorkspace.mockResolvedValue({
      workspace: { id: "w", name: "Starship", status: "active" },
      actor: { name: "E", email: "e@x.test", role: "editor" },
      _perm: { actions: ["view_studio"] },
    });
    mocks.api.listHierarchyClients.mockResolvedValue({ clients: [], unassigned: null, nextCursor: null });
    view(<ClientsPage />);
    await screen.findByRole("heading", { level: 1, name: "My projects" });
    expect(screen.queryByRole("tree")).toBeNull();
    expect(screen.queryByRole("button", { name: /project tree/ })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Breadcrumb" }).textContent).toBe("My projects");
  });
});

describe("moving by drag", () => {
  const link = (name: RegExp) => within(screen.getByRole("list", { name: "In Spring launch" })).getByRole("link", { name });

  it("files a project from the list into a folder of the tree", async () => {
    mocks.api.placeProject.mockResolvedValue({});
    view(spring);
    expect(drag((await screen.findAllByRole("link", { name: /Brand film/ }))[0]!, await rowOf("Autumn"))).toBe(true);
    await waitFor(() =>
      expect(mocks.api.placeProject).toHaveBeenCalledWith("p1", { containerId: "autumn", expectedContainerId: "spring" }),
    );
  });

  it("files a folder on a folder of the list", async () => {
    mocks.api.placeProject.mockResolvedValue({});
    view(spring);
    await rowOf("Spring launch");
    expect(drag(link(/Brand film/), link(/Teasers/))).toBe(true);
    await waitFor(() =>
      expect(mocks.api.placeProject).toHaveBeenCalledWith("p1", { containerId: "teasers", expectedContainerId: "spring" }),
    );
  });

  it("takes only places that can hold it: not its own, not itself, not another client", async () => {
    view(spring);
    fireEvent.keyDown(await rowOf("Beta"), { key: "ArrowRight" });
    await rowOf("Other");
    const film = link(/Brand film/);
    expect(drag(film, await rowOf("Spring launch"))).toBe(false);
    expect(drag(film, await rowOf("Beta"))).toBe(false);
    expect(drag(film, await rowOf("Other"))).toBe(false);
    expect(drag(await rowOf("Spring launch"), link(/Teasers/))).toBe(false);
    expect(mocks.api.placeProject).not.toHaveBeenCalled();
    expect(mocks.api.moveContainer).not.toHaveBeenCalled();
  });

  it("leaves the row where it was when the move fails, and says why", async () => {
    mocks.api.placeProject.mockRejectedValue(new ApiClientError(409, "CONTAINER_DEPTH_LIMIT", "raw"));
    view(spring);
    await rowOf("Autumn");
    drag(link(/Brand film/), await rowOf("Autumn"));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "Folders can go five levels deep.", tone: "urgent" }));
    expect(link(/Brand film/)).toBeTruthy();
  });
});
