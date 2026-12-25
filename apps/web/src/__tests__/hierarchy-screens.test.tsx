/** Clients, folders and My projects (FOLDERS-V2-AND-HIERARCHY-PLAN §13 and §14). */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientsPage } from "@/components/hierarchy/clients-page";
import { NodesPage } from "@/components/hierarchy/nodes-page";
import { ProjectsShell } from "@/components/hierarchy/projects-shell";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";
import { holdView, serveViews, type SavedViews } from "./saved-views";

const mocks = vi.hoisted(() => ({
  api: {
    getCurrentWorkspace: vi.fn(),
    listHierarchyClients: vi.fn(),
    listHierarchyNodes: vi.fn(),
    createContainer: vi.fn(),
    renameContainer: vi.fn(),
    moveContainer: vi.fn(),
    deleteContainer: vi.fn(),
    placeProject: vi.fn(),
    updateProject: vi.fn(),
    deleteProject: vi.fn(),
    createProject: vi.fn(),
    createClient: vi.fn(),
    listProjects: vi.fn(),
    claimProject: vi.fn(),
    listClients: vi.fn(),
    listProjectAccessRequests: vi.fn(),
  },
  replace: vi.fn(),
  toast: vi.fn(),
  request: vi.fn(),
}));
/** What the person chose before, by list. */
let saved: SavedViews;

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiRequest: mocks.request, api: { ...actual.api, ...mocks.api } };
});
vi.mock("next/navigation", () => {
  const router = { push: vi.fn(), replace: mocks.replace };
  return { useRouter: () => router, usePathname: () => "/projects", useParams: () => ({}) };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.toast }) }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children, breadcrumbs }: { children: React.ReactNode; breadcrumbs?: { label: string }[] }) => (
    <div>
      <nav aria-label="Breadcrumb">{breadcrumbs?.map((crumb) => crumb.label).join(" / ")}</nav>
      {children}
    </div>
  ),
}));

const workspace = (actions: string[], denied?: Record<string, string>) => ({
  workspace: { id: "w", name: "Starship", status: "active" },
  actor: { name: "A", email: "a@x.test", role: "x" },
  allowedProjectIds: [],
  _perm: { actions, ...(denied ? { denied } : {}) },
});
const MANAGER = ["view_studio", "manage_projects", "manage_team", "view_team"];
const EDIT = { actions: ["view", "update", "delete"] };

const folder = (id: string, name: string, extra = {}) => ({
  nodeType: "container",
  id,
  name,
  counts: { containers: 0, projects: 0 },
  rowVersion: 4,
  _perm: EDIT,
  ...extra,
});
const project = (id: string, name: string, extra = {}) => ({
  nodeType: "production",
  id,
  name,
  status: "active",
  dueAt: null,
  counts: { videos: 2 },
  _perm: EDIT,
  ...extra,
});
const ACME = { nodeType: "client", id: "acme", name: "Acme" };
const SPRING = { nodeType: "container", id: "spring", name: "Spring launch" };
const mine = (id: string, name: string, extra = {}) => ({
  id,
  name,
  clientId: null,
  clientName: null,
  clientCompany: null,
  status: "active",
  dueAt: null,
  totalTasks: 3,
  openTasks: 1,
  isAssignedToMe: true,
  ...extra,
});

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
  mocks.api.getCurrentWorkspace.mockResolvedValue(workspace(MANAGER));
  mocks.api.listProjectAccessRequests.mockResolvedValue({ requests: [], nextCursor: null });
  mocks.api.listClients.mockResolvedValue({ clients: [], nextCursor: null });
  mocks.api.listProjects.mockResolvedValue({ projects: [], nextCursor: null, _perm: { actions: [] } });
  mocks.api.listHierarchyClients.mockResolvedValue({
    clients: [{ id: "acme", name: "Acme", counts: { projects: 3 }, _perm: { actions: ["view"] } }],
    unassigned: { counts: { projects: 1 } },
    nextCursor: null,
  });
  mocks.api.listHierarchyNodes.mockImplementation(async ({ parentId }: { parentId?: string }) =>
    parentId === "spring"
      ? { path: [ACME, SPRING], containers: [folder("teaser", "Teasers")], projects: [], nextCursor: null }
      : {
          path: [ACME],
          containers: [
            folder("spring", "Spring launch", { counts: { containers: 1, projects: 0 } }),
            folder("autumn", "Autumn"),
          ],
          projects: [project("p1", "Brand film")],
          nextCursor: null,
        },
  );
});

const view = (page: React.ReactNode, search = "") => {
  const onUrlUpdate = vi.fn();
  renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} onUrlUpdate={onUrlUpdate} hasMemory>
      <ProjectsShell>{page}</ProjectsShell>
    </NuqsTestingAdapter>,
  );
  return onUrlUpdate;
};
const crumbs = () => screen.getByRole("navigation", { name: "Breadcrumb" }).textContent;
async function choose(title: string, action: string) {
  fireEvent.keyDown(await screen.findByRole("button", { name: `Actions for ${title}` }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: action }));
}

describe("/projects", () => {
  it("lists the clients and the projects without one", async () => {
    view(<ClientsPage />);
    const acme = await screen.findByRole("link", { name: /Acme/ });
    expect(acme.getAttribute("href")).toBe("/projects/clients/acme");
    expect(screen.getByRole("link", { name: /No client/ }).getAttribute("href")).toBe("/projects/clients/none");
    expect(screen.getByText("3 projects")).toBeTruthy();
    expect(crumbs()).toBe("Clients");
  });

  it("keeps Grid in the address and for the next time, and leaves the next level its own", async () => {
    const onUrlUpdate = view(<ClientsPage />);
    await screen.findByRole("link", { name: /Acme/ });
    fireEvent.click(screen.getByRole("button", { name: "Grid" }));
    await waitFor(() => expect(onUrlUpdate.mock.lastCall![0].queryString).toBe("?layout=grid"));
    expect((await screen.findByRole("link", { name: /Acme/ })).getAttribute("href")).toBe("/projects/clients/acme");
    await waitFor(() => expect(saved).toEqual({ clients: { lens: "grid" } }));
  });

  it("opens as it was left, unless the address says otherwise", async () => {
    saved = { clients: { lens: "grid" } };
    view(<ClientsPage />);
    expect((await screen.findByRole("button", { name: "Grid" })).getAttribute("aria-pressed")).toBe("true");
    cleanup();
    view(<ClientsPage />, "?layout=list");
    expect((await screen.findByRole("button", { name: "List" })).getAttribute("aria-pressed")).toBe("true");
    expect(saved).toEqual({ clients: { lens: "grid" } });
  });

  it("shows no client before it is known how", async () => {
    saved = { clients: { lens: "grid" } };
    const { serve, settle, release } = holdView(saved, "clients");
    mocks.request.mockImplementation(serve);
    view(<ClientsPage />);
    await waitFor(() => expect(mocks.api.listHierarchyClients).toHaveBeenCalled());
    await settle();
    expect(screen.queryByRole("link", { name: /Acme/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Grid" })).toBeNull();
    await release();
    expect(await screen.findByRole("link", { name: /Acme/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Grid" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("offers the first client when there is none", async () => {
    mocks.api.listHierarchyClients.mockResolvedValue({ clients: [], unassigned: null, nextCursor: null });
    mocks.api.createClient.mockResolvedValue({ client: { id: "c" } });
    view(<ClientsPage />);
    expect(await screen.findByText("No clients yet.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "New client" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "New client" }));
    fireEvent.change(screen.getByLabelText("Client name"), { target: { value: " Acme " } });
    fireEvent.click(screen.getByRole("button", { name: "Create client" }));
    await waitFor(() => expect(mocks.api.createClient).toHaveBeenCalledWith({ name: "Acme" }));
  });

  it("opens the new project from + New, again after it was closed", async () => {
    const onUrlUpdate = view(<ClientsPage />, "?new=1");
    expect(await screen.findByRole("dialog", { name: "New project" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(onUrlUpdate.mock.lastCall![0].queryString).toBe(""));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows My projects with who may claim what", async () => {
    mocks.api.listProjects.mockResolvedValue({
      projects: [mine("p1", "Brand film"), mine("p2", "Podcast", { isAssignedToMe: false })],
      nextCursor: null,
      _perm: { actions: ["claim_project"] },
    });
    view(<ClientsPage />, "?view=mine");
    const list = await screen.findByRole("list", { name: "My projects" });
    expect(within(list).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/projects/p1"]);
    expect(crumbs()).toBe("My projects");
    fireEvent.click(screen.getByRole("button", { name: "Claim Podcast" }));
    await waitFor(() => expect(mocks.api.claimProject).toHaveBeenCalledWith("p2"));
  });
});

describe("someone who works on single tasks", () => {
  beforeEach(() => {
    mocks.api.getCurrentWorkspace.mockResolvedValue(workspace(["view_studio", "request_project_access"]));
    mocks.api.listHierarchyClients.mockResolvedValue({ clients: [], unassigned: null, nextCursor: null });
    mocks.api.listProjects.mockResolvedValue({ projects: [mine("p1", "Brand film")], nextCursor: null, _perm: { actions: [] } });
  });

  it("gets My projects alone: no client, no folder, no way to make one", async () => {
    view(<ClientsPage />);
    expect((await screen.findByRole("link", { name: /Brand film/ })).getAttribute("href")).toBe("/projects/p1");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("My projects");
    expect(crumbs()).toBe("My projects");
    expect(document.body.textContent).not.toMatch(/client|folder/i);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("button", { name: /New/ })).toBeNull();
    expect(mocks.api.listHierarchyNodes).not.toHaveBeenCalled();
    // The shell asks once whether there is a tree; the page has no list of its own to ask for.
    expect(mocks.api.listHierarchyClients).toHaveBeenCalledTimes(1);
  });

  it("is told whom to ask when there is nothing", async () => {
    mocks.api.listProjects.mockResolvedValue({ projects: [], nextCursor: null, _perm: { actions: ["request_project_access"] } });
    view(<ClientsPage />);
    expect(await screen.findByText(/^No projects yet\. Ask a manager to add you/)).toBeTruthy();
  });

  it("gets the page of a thing that is not there for a folder", async () => {
    mocks.api.listHierarchyNodes.mockRejectedValue(new ApiClientError(404, "NOT_FOUND", "raw"));
    view(<NodesPage place={{ parentId: "spring" }} />);
    expect(await screen.findByText("This page is not available to you.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("raw");
    expect(crumbs()).toBe("Not available");
  });
});

describe("a client", () => {
  it.each([
    ["/projects", <ClientsPage key="c" />],
    ["a folder", <NodesPage key="n" place={{ parentId: "spring" }} />],
  ])("is sent to the portal from %s and nothing is asked for", async (_name, page) => {
    mocks.api.getCurrentWorkspace.mockResolvedValue(workspace(["view"]));
    view(page);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/portal"));
    for (const call of [mocks.api.listHierarchyClients, mocks.api.listHierarchyNodes, mocks.api.listProjects]) {
      expect(call).not.toHaveBeenCalled();
    }
    expect(document.body.textContent).toBe("");
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("a client's page and a folder's", () => {
  it("shows folders, then projects, and the way there", async () => {
    view(<NodesPage place={{ parentId: "spring" }} />);
    expect((await screen.findByRole("link", { name: /Teasers/ })).getAttribute("href")).toBe("/projects/folders/teaser");
    expect(crumbs()).toBe("Clients / Acme / Spring launch");
    cleanup();
    view(<NodesPage place={{ clientId: "acme" }} />);
    await screen.findByRole("link", { name: /Brand film/ });
    const links = within(screen.getByRole("list", { name: "In Acme" })).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/projects/folders/spring",
      "/projects/folders/autumn",
      "/projects/p1",
    ]);
    expect(screen.getByText("2 videos")).toBeTruthy();
  });

  it("offers both kinds when nothing is there, and only one primary button", async () => {
    mocks.api.listHierarchyNodes.mockResolvedValue({ path: [ACME], containers: [], projects: [], nextCursor: null });
    view(<NodesPage place={{ clientId: "acme" }} />);
    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "New folder" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "New project" })).toHaveLength(1);
  });

  it("makes a folder here, keeps the dialog for a taken name and sends the same key again", async () => {
    mocks.api.createContainer.mockRejectedValueOnce(new ApiClientError(409, "CONTAINER_NAME_TAKEN", "raw"));
    mocks.api.createContainer.mockResolvedValueOnce({ container: { id: "n", name: "Winter" } });
    view(<NodesPage place={{ clientId: "acme" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "New folder" }));
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "Winter" } });
    fireEvent.click(screen.getByRole("button", { name: "Create folder" }));
    expect((await screen.findByRole("alert")).textContent).toBe("A folder with this name is already here.");
    fireEvent.click(screen.getByRole("button", { name: "Create folder" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [first, second] = mocks.api.createContainer.mock.calls;
    expect(first![0]).toEqual({ clientId: "acme", name: "Winter" });
    expect(second![1]).toBe(first![1]);
  });

  it("makes a project in this folder, for this client", async () => {
    mocks.api.createProject.mockResolvedValue({ project: { id: "p9" } });
    view(<NodesPage place={{ parentId: "spring" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "New project" }));
    expect(screen.queryByRole("combobox", { name: "Client" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "Teaser" } });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    await waitFor(() =>
      expect(mocks.api.createProject).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Teaser", clientId: "acme", containerId: "spring" }),
      ),
    );
  });

  it("renames with the version it was shown", async () => {
    mocks.api.renameContainer.mockResolvedValue({});
    view(<NodesPage place={{ clientId: "acme" }} />);
    await choose("Autumn", "Rename");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Fall" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(mocks.api.renameContainer).toHaveBeenCalledWith("autumn", { name: "Fall", expectedRowVersion: 4 }));
  });

  it("shows only valid places to move to", async () => {
    mocks.api.moveContainer.mockResolvedValue({});
    view(<NodesPage place={{ clientId: "acme" }} />);
    await choose("Spring launch", "Move to…");
    const tree = await screen.findByRole("tree", { name: "Folders" });
    await within(tree).findByRole("treeitem", { name: /Autumn/ });
    expect(within(tree).queryByRole("treeitem", { name: /Spring launch/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Move here" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(within(tree).getByText("Autumn"));
    fireEvent.click(screen.getByRole("button", { name: "Move here" }));
    await waitFor(() => expect(mocks.api.moveContainer).toHaveBeenCalledWith("spring", { parentId: "autumn", expectedRowVersion: 4 }));
  });

  it("says where a project is when someone else moved it, and reads again", async () => {
    mocks.api.placeProject.mockRejectedValue(new ApiClientError(409, "PROJECT_MOVED", "raw"));
    view(<NodesPage place={{ clientId: "acme" }} />);
    await choose("Brand film", "Move to…");
    fireEvent.click(await screen.findByText("Autumn", { selector: "[role=tree] *" }));
    const before = mocks.api.listHierarchyNodes.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Move here" }));
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        message: "Someone else moved this project. Showing where it is now.",
        tone: "attention",
      }),
    );
    expect(mocks.api.placeProject).toHaveBeenCalledWith("p1", { containerId: "autumn", expectedContainerId: null });
    await waitFor(() => expect(mocks.api.listHierarchyNodes.mock.calls.length).toBeGreaterThan(before));
  });

  it("deletes an empty folder, and a project only by its name", async () => {
    mocks.api.deleteContainer.mockResolvedValue({ deleted: true });
    mocks.api.deleteProject.mockResolvedValue({});
    view(<NodesPage place={{ clientId: "acme" }} />);
    await choose("Autumn", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await waitFor(() => expect(mocks.api.deleteContainer).toHaveBeenCalledWith("autumn", 4));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await choose("Brand film", "Delete");
    expect(screen.getByRole("dialog").textContent).toContain("You can restore it from Recently deleted in Settings for 30 days.");
    expect(screen.getByRole("dialog").textContent).not.toMatch(/undone/);
    fireEvent.click(screen.getByRole("button", { name: "Delete project" }));
    expect(mocks.api.deleteProject).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Type Brand film to confirm"), { target: { value: "Brand film" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete project" }));
    await waitFor(() => expect(mocks.api.deleteProject).toHaveBeenCalledWith("p1"));
  });

  it("does not try to delete a folder with something in it", async () => {
    view(<NodesPage place={{ clientId: "acme" }} />);
    await choose("Spring launch", "Delete");
    expect(screen.getAllByText("Move or delete what is inside first.").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    expect(mocks.api.deleteContainer).not.toHaveBeenCalled();
  });

  it("has no menu and no buttons for someone who may only look", async () => {
    mocks.api.getCurrentWorkspace.mockResolvedValue(workspace(["view_studio"]));
    mocks.api.listHierarchyNodes.mockResolvedValue({
      path: [ACME],
      containers: [folder("spring", "Spring launch", { _perm: { actions: ["view"] } })],
      projects: [project("p1", "Brand film", { _perm: { actions: ["view"] } })],
      nextCursor: null,
    });
    view(<NodesPage place={{ clientId: "acme" }} />);
    await screen.findByRole("link", { name: /Brand film/ });
    expect(screen.queryByRole("button", { name: /Actions|New/ })).toBeNull();
  });

  it("shows nothing of a client before it is known how", async () => {
    saved = { containers: { lens: "grid" } };
    const { serve, settle, release } = holdView(saved, "containers");
    mocks.request.mockImplementation(serve);
    view(<NodesPage place={{ clientId: "acme" }} />);
    await waitFor(() => expect(mocks.api.listHierarchyNodes).toHaveBeenCalled());
    await settle();
    expect(screen.queryByRole("link", { name: /Autumn/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Grid" })).toBeNull();
    await release();
    expect(await screen.findByRole("link", { name: /Autumn/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Grid" }).getAttribute("aria-pressed")).toBe("true");
  });

  it.each(["", "?layout=grid", "?layout=list"])("links to the next level without how this one is shown, at '%s'", async (search) => {
    view(<NodesPage place={{ clientId: "acme" }} />, search);
    const hrefOf = async (name: RegExp) => (await screen.findByRole("link", { name })).getAttribute("href");
    expect(await hrefOf(/Spring launch/)).toBe("/projects/folders/spring");
    expect(await hrefOf(/Autumn/)).toBe("/projects/folders/autumn");
    expect(await hrefOf(/Brand film/)).toBe("/projects/p1");
  });

  it("keeps the buttons in a read-only workspace, with the reason", async () => {
    mocks.api.getCurrentWorkspace.mockResolvedValue(workspace(["view_studio"], { manage_projects: "read_only" }));
    view(<NodesPage place={{ clientId: "acme" }} />);
    const button = await screen.findByRole("button", { name: "New project" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
