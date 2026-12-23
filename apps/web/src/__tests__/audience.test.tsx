/**
 * Who is shown what on the screens of P1-B (Review Point 2). The server decides; here is
 * what its answers become, and that a client's browser does not even ask.
 */
import * as React from "react";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientsPage } from "@/components/hierarchy/clients-page";
import { NodesPage } from "@/components/hierarchy/nodes-page";
import { ProjectsShell } from "@/components/hierarchy/projects-shell";
import { ProjectPage } from "@/components/production/project-page";
import { TasksPage } from "@/components/tasks/tasks-page";
import { UploadsProvider } from "@/components/uploads/uploads-provider";
import { api, ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ router: { push: vi.fn(), replace: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router, usePathname: () => "/projects", useParams: () => ({}) }));
vi.mock("next/dynamic", () => ({ default: () => () => <div>editor</div> }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({
    children,
    breadcrumbs,
    sidebar,
    inspector,
  }: {
    children: React.ReactNode;
    breadcrumbs?: { label: string }[];
    sidebar?: { content: React.ReactNode };
    inspector?: React.ReactNode;
  }) => (
    <div>
      <nav aria-label="Breadcrumb">{breadcrumbs?.map((crumb) => crumb.label).join(" / ")}</nav>
      {sidebar?.content}
      {children}
      {inspector}
    </div>
  ),
}));

/** Every page this work adds or changes, as the router renders it. */
const PAGES: Record<string, () => React.ReactNode> = {
  "/projects": () => <ProjectsShell><ClientsPage /></ProjectsShell>,
  "/projects/clients/[clientId]": () => <ProjectsShell><NodesPage place={{ clientId: "acme" }} /></ProjectsShell>,
  "/projects/folders/[containerId]": () => <ProjectsShell><NodesPage place={{ parentId: "spring" }} /></ProjectsShell>,
  "/projects/[projectId]": () => <ProjectsShell><ProjectPage projectId="p1" /></ProjectsShell>,
  "/tasks": () => <TasksPage />,
  "/tasks?project=&task=": () => <TasksPage />,
};
const NAMES = Object.keys(PAGES);

/** What the server answers to each call; any other is refused as for someone from outside. */
let answers: Record<string, unknown>;
let asked: string[];
let refusal: ApiClientError;

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // Everything is near the screen, so that the script section asks too.
  globalThis.IntersectionObserver = class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe() {
      this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as never);
    }
    unobserve() {}
    disconnect() {}
  } as never;
  Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
});
beforeEach(() => {
  asked = [];
  answers = {};
  refusal = new ApiClientError(403, "FORBIDDEN", "raw");
  const calls: Record<string, unknown> = api;
  for (const name of Object.keys(calls)) {
    if (name === "getTasksCsvUrl") continue;
    vi.spyOn(calls as Record<string, () => unknown>, name).mockImplementation(async () => {
      asked.push(name);
      if (name in answers) return answers[name];
      throw refusal;
    });
  }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function open(name: string) {
  const search = name === "/tasks?project=&task=" ? "?project=p1&task=t1" : "";
  renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} hasMemory>
      <UploadsProvider>{PAGES[name]!()}</UploadsProvider>
    </NuqsTestingAdapter>,
  );
  await act(async () => {});
}
const studio = (actions: string[]) => ({
  workspace: { id: "w", name: "Starship", status: "active" },
  actor: { name: "A", email: "a@x.test", role: "x" },
  _perm: { actions },
});

describe("a client", () => {
  it.each(NAMES)("is sent from %s to the portal, and nothing is asked for", async (name) => {
    answers.getCurrentWorkspace = studio(["view"]);
    await open(name);
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith("/portal"));
    expect(asked).toEqual(["getCurrentWorkspace"]);
    expect(document.body.textContent).toBe("");
  });
});

describe("a guest, who has no session here", () => {
  it.each(NAMES)("gets no data on %s", async (name) => {
    refusal = new ApiClientError(401, "UNAUTHENTICATED", "raw");
    await open(name);
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    expect(screen.queryByRole("tree")).toBeNull();
    expect(screen.queryByRole("link", { name: /Brand film|Hero|Acme/ })).toBeNull();
    for (const button of screen.queryAllByRole("button")) expect(button.textContent).toMatch(/Try again|Retry|^$/);
    expect(document.body.textContent).not.toContain("raw");
  });
});

describe("someone here only through a task", () => {
  /** In no answer of the server, as P1-A tests; it must not come from anywhere else either. */
  const PLACES = /Spring launch|\/folders\/|\/clients\//;

  beforeEach(() => {
    const task = {
      id: "t1", title: "Cut the hero", projectId: "p1", projectName: "Brand film", description: null, statusId: "todo", statusLabel: "To do",
      statusColor: "#888888", systemCategory: "todo", assigneeId: "me", assigneeName: "Priya", priority: "medium", dueAt: null, rowVersion: 1,
      _perm: { actions: ["view", "update"] },
    };
    const statuses = [{ id: "todo", label: "To do", color: "#888888", systemCategory: "todo", isDefault: true }];
    const project = { id: "p1", name: "Brand film", status: "active", dueAt: null, _perm: { actions: ["view", "view_members"] } };
    answers = {
      getCurrentWorkspace: studio(["view_studio", "request_project_access"]),
      listHierarchyClients: { clients: [], unassigned: null, nextCursor: null },
      listProjects: {
        projects: [{ ...project, clientId: "acme", clientName: "Acme", clientCompany: null, totalTasks: 3, openTasks: 1, isAssignedToMe: true }],
        nextCursor: null,
        _perm: { actions: ["request_project_access"] },
      },
      getProject: { project: { ...project, description: null }, statuses },
      getProjectWorkspace: {
        project: { ...project, client: { id: "acme", name: "Acme" } },
        path: [],
        people: [],
        peopleCount: 0,
        tabs: ["normal"],
        sections: ["edited"],
        canManageShares: false,
      },
      listEdited: { items: [], nextCursor: null },
      listProjectVideos: { assets: [], nextCursor: null, folderCounts: { all: 0, unfiled: 0, archived: 0, folders: [] } },
      listProjectFolders: { folders: [] },
      getKanbanBoard: { statuses, columns: { todo: { tasks: [task], totalCount: 1, hasMore: false } } },
      listTasks: { tasks: [task], hasMore: false, nextCursor: null },
    };
  });

  it.each([
    ["/projects", "Brand film"],
    ["/projects/[projectId]", "No videos yet."],
    ["/tasks", "Cut the hero"],
    ["/tasks?project=&task=", "Cut the hero"],
  ])("has %s, with no tree, no place and no name of a folder", async (name, shown) => {
    await open(name);
    expect((await screen.findAllByText(shown)).length).toBeGreaterThan(0);
    expect(screen.queryByRole("tree")).toBeNull();
    expect(document.body.innerHTML).not.toMatch(PLACES);
    for (const call of ["listHierarchyNodes", "listRaw", "listScripts", "listMembers", "listProjectMembers", "listShareLinks", "listClients"]) {
      expect(asked, call).not.toContain(call);
    }
  });

  it.each(["/projects/clients/[clientId]", "/projects/folders/[containerId]"])("gets nothing on %s", async (name) => {
    refusal = new ApiClientError(404, "NOT_FOUND", "raw");
    await open(name);
    expect(await screen.findByText("This page is not available to you.")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Breadcrumb" }).textContent).toBe("Not available");
    expect(screen.queryByRole("tree")).toBeNull();
  });
});
