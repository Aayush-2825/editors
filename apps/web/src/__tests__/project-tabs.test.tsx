/** A project's Storyboards and Scripts views, under the same header (DESIGN_SYSTEM 6.3). */
import * as React from "react";
import { cleanup, screen, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectsShell } from "@/components/hierarchy/projects-shell";
import { ProjectScripts } from "@/components/production/project-scripts";
import { BoardList } from "@/components/storyboards/board-list";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: {
    getCurrentWorkspace: vi.fn(),
    listHierarchyClients: vi.fn(),
    listHierarchyNodes: vi.fn(),
    getProjectWorkspace: vi.fn(),
    listTasks: vi.fn(),
    listScripts: vi.fn(),
  },
  boards: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn() },
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/lib/storyboard-api", () => ({ boardApi: { list: mocks.boards } }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router, useParams: () => ({ projectId: "p1" }), usePathname: () => "/projects/p1/scripts" }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: vi.fn() }) }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const header = (over = {}) => ({
  project: { id: "p1", name: "Brand film", status: "active", dueAt: null, client: { id: "acme", name: "Acme" }, _perm: { actions: ["view"] } },
  path: [{ nodeType: "client", id: "acme", name: "Acme" }],
  people: [],
  peopleCount: 0,
  tabs: ["normal"],
  sections: ["edited"],
  canManageShares: false,
  ...over,
});
const scripts = (actions: string[]) => ({
  scripts: [{ id: "s1", title: "Cold open", productionStatus: "drafted" }],
  nextCursor: null,
  _perm: { actions },
});

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.resetAllMocks();
  errors = vi.spyOn(console, "error");
  mocks.api.getCurrentWorkspace.mockResolvedValue({ workspace: { id: "w", name: "S", status: "active" }, actor: { name: "A", email: "a@x.test", role: "x" }, _perm: { actions: ["view_studio"] } });
  mocks.api.listHierarchyClients.mockResolvedValue({ clients: [], unassigned: null, nextCursor: null });
  mocks.api.listHierarchyNodes.mockResolvedValue({ path: [], containers: [], projects: [], nextCursor: null });
  mocks.api.getProjectWorkspace.mockResolvedValue(header());
  mocks.api.listTasks.mockResolvedValue({ tasks: [], nextCursor: null, totalCount: 0 });
  mocks.api.listScripts.mockResolvedValue(scripts(["view_studio", "write_script"]));
  mocks.boards.mockResolvedValue({ storyboards: [{ id: "b1", title: "Opening", status: "draft", aspectRatio: "16:9" }], nextCursor: null, _perm: { actions: ["create_storyboard"] } });
});
afterEach(() => {
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
  cleanup();
});

const show = (page: React.ReactNode) =>
  renderWithTooltips(
    <NuqsTestingAdapter hasMemory>
      <ProjectsShell>{page}</ProjectsShell>
    </NuqsTestingAdapter>,
  );
const current = () => within(screen.getByRole("navigation", { name: "Project views" })).getByRole("link", { current: "page" }).textContent;

describe("the Scripts view of a project", () => {
  it("lists the project's scripts, asked for by its id, with New script", async () => {
    show(<ProjectScripts projectId="p1" />);
    expect((await screen.findByRole("link", { name: /Cold open/ })).getAttribute("href")).toBe("/scripts/s1");
    expect(mocks.api.listScripts).toHaveBeenCalledWith(undefined, expect.objectContaining({ projectId: "p1" }), expect.anything());
    expect(current()).toBe("Scripts");
    expect(screen.getByRole("button", { name: "New script" })).toBeTruthy();
  });

  it("has no New script for someone who may not write one", async () => {
    mocks.api.listScripts.mockResolvedValue(scripts(["view_studio"]));
    show(<ProjectScripts projectId="p1" />);
    await screen.findByRole("link", { name: /Cold open/ });
    expect(screen.queryByRole("button", { name: "New script" })).toBeNull();
  });

  it("asks for nothing and shows nothing of it to someone here only through a task", async () => {
    mocks.api.getProjectWorkspace.mockResolvedValue(header({ path: [] }));
    show(<ProjectScripts projectId="p1" />);
    expect(await screen.findByText("This page is not available to you.")).toBeTruthy();
    expect(mocks.api.listScripts).not.toHaveBeenCalled();
    expect(screen.queryByRole("navigation", { name: "Project views" })).toBeNull();
  });
});

describe("the Storyboards view of a project", () => {
  it("lists the boards under the project's header, with New storyboard", async () => {
    show(<BoardList />);
    expect((await screen.findByRole("link", { name: /Opening/ })).getAttribute("href")).toBe("/storyboards/b1");
    expect(screen.getByRole("heading", { level: 1, name: "Brand film" })).toBeTruthy();
    expect(current()).toBe("Storyboards");
    expect(screen.getByRole("button", { name: "New storyboard" })).toBeTruthy();
  });
});
