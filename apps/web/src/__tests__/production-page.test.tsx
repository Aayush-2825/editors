/** A project: its header, and Edited (FOLDERS-V2-AND-HIERARCHY-PLAN §13). */
import * as React from "react";
import { QueryClient } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectsShell } from "@/components/hierarchy/projects-shell";
import { ProjectPage } from "@/components/production/project-page";
import { blockedMove } from "@/components/production/use-edited";
import { UploadTray } from "@/components/uploads/upload-tray";
import { UploadsProvider } from "@/components/uploads/uploads-provider";
import { ApiClientError } from "@/lib/api-client";
import { file, fromDisk } from "./disk";
import { renderWithTooltips } from "./render";
import { holdView, serveViews, type SavedViews } from "./saved-views";

const mocks = vi.hoisted(() => ({
  api: {
    getCurrentWorkspace: vi.fn(),
    listHierarchyClients: vi.fn(),
    listHierarchyNodes: vi.fn(),
    listProjects: vi.fn(),
    getProject: vi.fn(),
    getProjectWorkspace: vi.fn(),
    updateProject: vi.fn(),
    listEdited: vi.fn(),
    planVideo: vi.fn(),
    listProjectVideos: vi.fn(),
    listProjectFolders: vi.fn(),
    createProjectFolder: vi.fn(),
    deleteProjectFolder: vi.fn(),
    listProjectMembers: vi.fn(),
    updateProjectMemberAssignment: vi.fn(),
    listRaw: vi.fn(),
    listShareLinks: vi.fn(),
    listMembers: vi.fn(),
    listTasks: vi.fn(),
    getKanbanBoard: vi.fn(),
    listWorkflowStatuses: vi.fn(),
    updateTask: vi.fn(),
    updateVideoAsset: vi.fn(),
    archiveVideoAsset: vi.fn(),
    unarchiveVideoAsset: vi.fn(),
    deleteVideoAsset: vi.fn(),
    deleteVideoVersion: vi.fn(),
    getVideoVersionDetail: vi.fn(),
  },
  router: { push: vi.fn(), replace: vi.fn() },
  uploadFile: vi.fn(),
  pickFiles: vi.fn(),
  toast: vi.fn(),
  request: vi.fn(),
}));
/** What the person chose before, by list. */
let saved: SavedViews;

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiRequest: mocks.request, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/lib/video-upload", () => ({ uploadFile: mocks.uploadFile }));
vi.mock("@/lib/pick-files", () => ({ pickFiles: mocks.pickFiles }));
vi.mock("@/components/project-canvas/project-canvas", () => ({ default: ({ projectId }: { projectId: string }) => <div data-testid="canvas">{projectId}</div> }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router, usePathname: () => "/projects/p1" }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.toast }) }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children, breadcrumbs, sidebar }: { children: React.ReactNode; breadcrumbs?: { label: string }[]; sidebar?: { content: React.ReactNode } }) => (
    <div>
      <nav aria-label="Breadcrumb">{breadcrumbs?.map((crumb) => crumb.label).join(" / ")}</nav>
      {sidebar?.content}
      {children}
    </div>
  ),
}));

const PROJECT_ACTIONS = ["view", "upload", "update", "view_members", "manage_access", "create_folder", "delete_folder", "create_task", "assign", "share_link_create"];
const header = (extra = {}) => ({
  project: {
    id: "p1",
    name: "Brand film",
    status: "active",
    dueAt: "2027-01-04T23:59:59Z",
    client: { id: "acme", name: "Acme" },
    _perm: { actions: PROJECT_ACTIONS },
  },
  path: [
    { nodeType: "client", id: "acme", name: "Acme" },
    { nodeType: "container", id: "spring", name: "Spring launch" },
  ],
  people: [{ name: "Priya", role: "editor" }],
  peopleCount: 3,
  tabs: ["normal"],
  sections: ["edited"],
  canManageShares: true,
  ...extra,
});
const video = (id: string, name: string, extra = {}) => ({
  deliverableId: id,
  name,
  description: "Fast cuts",
  group: null,
  posterUrl: null,
  durationMs: 61_000,
  versionId: `v-${id}`,
  versionNumber: 3,
  status: { source: "task", key: "in_review", label: "With the client" },
  editor: { name: "Priya" },
  client: { name: "Acme" },
  dueAt: null,
  taskId: `t-${id}`,
  _perm: { actions: ["view", "update", "upload", "archive", "delete_deliverable"], rowVersion: 7 },
  ...extra,
});
const planned = video("d2", "Teaser", { versionId: null, versionNumber: null, durationMs: null, status: { source: "task", key: "backlog", label: "Backlog" } });
const STATUSES = [
  ["s1", "Backlog", "backlog"],
  ["s2", "In progress", "in_progress"],
  ["s3", "With the client", "in_review"],
  ["s4", "Approved", "approved"],
  ["s5", "Delivered", "delivered"],
  ["s6", "Archived", "archived"],
].map(([id, label, systemCategory]) => ({ id, label, systemCategory }));
const task = (id: string, status: number, extra = {}) => ({
  id,
  rowVersion: 4,
  statusId: STATUSES[status]!.id,
  systemCategory: STATUSES[status]!.systemCategory,
  _perm: { actions: ["view", "update"] },
  ...extra,
});
/** The header's "more" menu, and the names in it. */
async function more() {
  fireEvent.keyDown(await screen.findByRole("button", { name: "Actions for this project" }), { key: "Enter" });
  return screen.findAllByRole("menuitem");
}
const openMembers = async () => fireEvent.click((await more()).find((item) => item.textContent === "Members")!);
const studio = (actions: string[]) => ({
  workspace: { id: "w", name: "Starship", status: "active" },
  actor: { name: "A", email: "a@x.test", role: "x" },
  _perm: { actions },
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
  const { api } = mocks;
  api.getCurrentWorkspace.mockResolvedValue(studio(["view_studio", "manage_projects", "view_team"]));
  api.listHierarchyClients.mockResolvedValue({ clients: [], unassigned: null, nextCursor: null });
  api.listHierarchyNodes.mockResolvedValue({ path: [], containers: [], projects: [], nextCursor: null });
  api.getProject.mockResolvedValue({ project: { description: "Two minutes, warm." }, statuses: [] });
  api.getProjectWorkspace.mockResolvedValue(header());
  api.listEdited.mockResolvedValue({ items: [video("d1", "Hero"), planned], nextCursor: null });
  api.listProjectVideos.mockResolvedValue({
    assets: [],
    nextCursor: null,
    folderCounts: { all: 2, unfiled: 1, archived: 1, folders: [{ folderName: "Reels", count: 1 }] },
  });
  api.listProjectFolders.mockResolvedValue({ folders: [{ id: "g1", name: "Reels" }] });
  api.listProjectMembers.mockResolvedValue({ members: [], nextCursor: null });
  api.listTasks.mockResolvedValue({ tasks: [], nextCursor: null });
  api.getKanbanBoard.mockResolvedValue({ statuses: [], columns: {} });
  api.listWorkflowStatuses.mockResolvedValue({ statuses: STATUSES });
  api.listRaw.mockResolvedValue({ path: [], folders: [], files: [], nextCursor: null });
  api.listShareLinks.mockResolvedValue({ shareLinks: [], nextCursor: null, _perm: { actions: [] } });
  api.listMembers.mockResolvedValue({
    members: [
      { id: "m1", userId: "u1", name: "Priya", role: "editor" },
      { id: "m2", userId: "u2", name: "Sofia", role: "client_reviewer" },
    ],
    nextCursor: null,
  });
});

const view = (search = "") => {
  const onUrlUpdate = vi.fn();
  renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} onUrlUpdate={onUrlUpdate} hasMemory>
      <UploadsProvider>
        <ProjectsShell>
          <ProjectPage projectId="p1" />
        </ProjectsShell>
        {/* The shell's tray, where a file that did not upload is reported. */}
        <UploadTray />
      </UploadsProvider>
    </NuqsTestingAdapter>,
  );
  return onUrlUpdate;
};
const crumbs = () => screen.getByRole("navigation", { name: "Breadcrumb" }).textContent;
async function choose(title: string, action: string | RegExp) {
  fireEvent.keyDown(await screen.findByRole("button", { name: `Actions for ${title}` }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: action }));
}

describe("the header", () => {
  it("says what the project is, where it is and who is in it", async () => {
    view();
    expect(await screen.findByRole("heading", { level: 1, name: "Brand film" })).toBeTruthy();
    expect(crumbs()).toBe("Clients / Acme / Spring launch / Brand film");
    expect(screen.getByRole("link", { name: "Acme" }).getAttribute("href")).toBe("/projects/clients/acme");
    expect(screen.getByText(/^Due 4 Jan/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Members: Priya, Editor; 2 others" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Tasks" }).getAttribute("href")).toBe("/tasks?project=p1");
    const items = await more();
    expect(items.find((item) => item.textContent === "Recently deleted")?.getAttribute("href")).toBe("/projects/p1/deleted");
  });

  it("says how many tasks the project has", async () => {
    mocks.api.getKanbanBoard.mockResolvedValue({ statuses: [], columns: { s1: { totalCount: 4 }, s2: { totalCount: 3 } } });
    view();
    expect(await screen.findByRole("link", { name: "Tasks 7" })).toBeTruthy();
  });

  it("says Tasks with no number when they could not be counted", async () => {
    mocks.api.getKanbanBoard.mockRejectedValue(new Error("offline"));
    view();
    const link = await screen.findByRole("link", { name: "Tasks" });
    await waitFor(() => expect(mocks.api.getKanbanBoard).toHaveBeenCalled());
    expect(link.textContent).not.toMatch(/\d/);
    expect(screen.getByRole("heading", { level: 1, name: "Brand film" })).toBeTruthy();
  });

  it("keeps the description behind Details", async () => {
    view();
    fireEvent.click(await screen.findByRole("button", { name: "Details" }));
    const panel = await screen.findByRole("complementary", { name: "Details" });
    expect(await within(panel).findByText("Two minutes, warm.")).toBeTruthy();
    expect(within(panel).getByText("Acme")).toBeTruthy();
  });

  it("has one primary button, the project's tabs, and no word of a canvas", async () => {
    const errors = vi.spyOn(console, "error");
    view();
    expect(await screen.findAllByRole("button", { name: "New video" })).toHaveLength(1);
    const tabs = within(screen.getByRole("navigation", { name: "Project views" })).getAllByRole("link");
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute("href"), tab.getAttribute("aria-current")])).toEqual([
      ["Normal", "/projects/p1", "page"],
      ["Storyboards", "/projects/p1/storyboards", null],
      ["Scripts", "/projects/p1/scripts", null],
    ]);
    expect(document.body.textContent).not.toMatch(/canvas/i);
    await screen.findByRole("list", { name: "Edited videos" });
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("has a Canvas view when the server names it, kept in the address", async () => {
    mocks.api.getProjectWorkspace.mockResolvedValue(header({ tabs: ["normal", "canvas"] }));
    const onUrlUpdate = view();
    const tab = await screen.findByRole("link", { name: "Canvas" });
    expect(screen.queryByTestId("canvas")).toBeNull();
    fireEvent.click(tab);
    expect((await screen.findByTestId("canvas")).textContent).toBe("p1");
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalledWith(expect.objectContaining({ queryString: "?tab=canvas" })));
  });

  it("opens on the Canvas view from a link to it", async () => {
    mocks.api.getProjectWorkspace.mockResolvedValue(header({ tabs: ["normal", "canvas"] }));
    view("?tab=canvas");
    expect(await screen.findByTestId("canvas")).toBeTruthy();
  });

  it("keeps the board's header on one row, with Details and Share also under More", async () => {
    mocks.api.getProjectWorkspace.mockResolvedValue(header({ tabs: ["normal", "canvas"] }));
    view("?tab=canvas");
    await screen.findByTestId("canvas");
    const heading = screen.getByRole("heading", { level: 1, name: "Brand film" });
    expect(heading.closest("header")!.className).toContain("lg:flex-nowrap");
    expect(screen.getByRole("button", { name: "Details" }).className).toContain("lg:max-xl:hidden");
    const items = await more();
    for (const name of ["Details", "Share"]) expect(items.find((item) => item.textContent === name)?.className).toContain("lg:max-xl:flex");
  });

  it("changes the status in place", async () => {
    mocks.api.updateProject.mockResolvedValue({});
    view();
    fireEvent.change(await screen.findByRole("combobox", { name: "Project status" }), { target: { value: "on_hold" } });
    await waitFor(() => expect(mocks.api.updateProject).toHaveBeenCalledWith("p1", { status: "on_hold" }));
  });

  it("reads Raw and its owners again when someone joins the project", async () => {
    mocks.api.listProjectMembers.mockResolvedValue({
      members: [{ id: "m1", name: "Priya", role: "editor", email: null, isAssignedToProject: false, hasProjectAccess: false }],
      nextCursor: null,
    });
    mocks.api.getProjectWorkspace.mockResolvedValue(header({ sections: ["edited", "raw"] }));
    mocks.api.updateProjectMemberAssignment.mockResolvedValue({});
    view();
    await openMembers();
    const add = await screen.findByRole("button", { name: "Add Priya" });
    await screen.findByText(/^Nothing here yet/);
    mocks.api.listRaw.mockClear();
    fireEvent.click(add);
    await waitFor(() => expect(mocks.api.listRaw).toHaveBeenCalled());
  });

  it("lists only who is in the project to someone who cannot change that", async () => {
    const person = (id: string, name: string, extra = {}) => ({ id, name, role: "editor", isAssignedToProject: false, hasProjectAccess: false, ...extra });
    mocks.api.listProjectMembers.mockResolvedValue({
      members: [
        person("m1", "Priya", { isAssignedToProject: true }),
        person("m2", "Ben"),
        person("m3", "Sofia", { role: "client_reviewer" }),
      ],
      nextCursor: null,
    });
    mocks.api.getProjectWorkspace.mockResolvedValue(
      header({ project: { ...header().project, _perm: { actions: ["view", "view_members"] } } }),
    );
    view();
    await openMembers();
    const list = await screen.findByRole("list", { name: "Members" });
    expect(list.textContent).toContain("Priya");
    expect(list.textContent).not.toMatch(/Ben|Sofia/);
  });

  it("opens Members and Shares beside the page, one at a time", async () => {
    view();
    await openMembers();
    expect(await screen.findByRole("complementary", { name: "Members" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByRole("complementary", { name: "Shares" })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Members" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Edited" })).toBeTruthy();
  });
});

describe("the status and editor of a video", () => {
  const pick = (name = "Teaser") => screen.findByRole<HTMLSelectElement>("combobox", { name: `Status of ${name}` });

  it("stand side by side at the foot of the card", async () => {
    mocks.api.listTasks.mockResolvedValue({ tasks: [task("t-d2", 0)], nextCursor: null });
    view();
    const pieces = (await pick()).closest("[data-media-meta]")!.children;
    expect([...pieces].slice(1).map((piece) => piece.textContent)).toEqual(["Editor: PPriya"]);
    expect(pieces).toHaveLength(2);
  });

  it("changes the status on the tile, at once and with the version of the task", async () => {
    mocks.api.listTasks.mockResolvedValue({ tasks: [task("t-d2", 0)], nextCursor: null });
    let agree: (value: unknown) => void = () => {};
    mocks.api.updateTask.mockReturnValue(new Promise((resolve) => (agree = resolve)));
    view();
    fireEvent.change(await pick(), { target: { value: "s2" } });
    expect((await pick()).value).toBe("s2");
    expect(mocks.api.updateTask).toHaveBeenCalledWith("t-d2", { statusId: "s2", expectedRowVersion: 4 });
    mocks.api.listTasks.mockResolvedValue({ tasks: [task("t-d2", 1, { rowVersion: 5 })], nextCursor: null });
    mocks.api.listEdited.mockClear();
    agree({});
    await waitFor(() => expect(mocks.api.listEdited).toHaveBeenCalled());
    expect((await pick()).value).toBe("s2");
  });

  it("puts it back and says why when the server refuses", async () => {
    mocks.api.listTasks.mockResolvedValue({ tasks: [task("t-d2", 0)], nextCursor: null });
    mocks.api.updateTask.mockRejectedValue(new ApiClientError(409, "STALE_RESOURCE", "Changed."));
    view();
    fireEvent.change(await pick(), { target: { value: "s2" } });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "urgent", message: expect.stringContaining("Someone else") })));
    await waitFor(async () => expect((await pick()).value).toBe("s1"));
  });

  it.each([
    ["Backlog", 0, ["Backlog", "In progress"]],
    ["In progress", 1, ["In progress"]],
    ["Approved", 3, ["Approved", "Delivered"]],
  ] as const)("offers from %s only what a person may do, and says why not for the rest", async (_name, status, open) => {
    const perm = { actions: ["view", "update", ...(status === 3 ? ["deliver"] : [])] };
    mocks.api.listTasks.mockResolvedValue({ tasks: [task("t-d2", status, { _perm: perm })], nextCursor: null });
    view();
    const options = [...(await pick()).options];
    expect(options.filter((option) => !option.disabled).map((option) => option.textContent)).toEqual(open);
    for (const option of options.filter((each) => each.disabled)) expect(option.textContent).toMatch(/ \(.+\)$/);
    expect(options.map((option) => option.value)).not.toContain("s6");
  });

  it("can be changed again when the lists could not be read after a change", async () => {
    mocks.api.listTasks.mockResolvedValue({ tasks: [task("t-d2", 0)], nextCursor: null });
    mocks.api.updateTask.mockResolvedValue({});
    const invalidate = vi.spyOn(QueryClient.prototype, "invalidateQueries").mockRejectedValue(new Error("offline"));
    try {
      view();
      fireEvent.change(await pick(), { target: { value: "s2" } });
      await waitFor(() => expect(invalidate).toHaveBeenCalled());
      // What the server last said, not the choice for ever.
      await waitFor(async () => expect((await pick()).value).toBe("s1"));
      fireEvent.change(await pick(), { target: { value: "s2" } });
      await waitFor(() => expect(mocks.api.updateTask).toHaveBeenCalledTimes(2));
    } finally {
      invalidate.mockRestore();
    }
  });

  it("offers an archived task its way back only to a manager", () => {
    const archived = (perm: object) => blockedMove(task("t", 5, { _perm: perm }) as never, "backlog");
    expect(archived({ actions: ["view", "update"] })).toBe("by a manager");
    expect(archived({ actions: ["view", "update"], denied: { archive: "state" } })).toBeUndefined();
  });

  it.each([
    ["in_review", 2],
    ["approved", 3],
    ["delivered", 4],
    ["archived", 5],
  ] as const)("offers another status of %s only to a manager", (category, status) => {
    const other = (perm: object) => blockedMove(task("t", status, { _perm: perm }) as never, category);
    expect(other({ actions: ["view", "update"] })).toBe("by a manager");
    expect(other({ actions: ["view", "update"], denied: { archive: "state" } })).toBeUndefined();
    expect(other({ actions: ["view", "update", "archive"] })).toBeUndefined();
  });

  it.each([
    ["backlog", 0],
    ["in_progress", 1],
  ] as const)("offers another status of %s to anyone who may change the task", (category, status) => {
    expect(blockedMove(task("t", status) as never, category)).toBeUndefined();
  });

  it.each(["grid", "list"])("says Ready to send in the %s, whatever the task says", async (mode) => {
    const ready = video("d1", "Hero", { status: { source: "review", key: "ready_to_send", label: "Ready to send" } });
    mocks.api.listEdited.mockResolvedValue({ items: [ready, planned], nextCursor: null });
    mocks.api.listTasks.mockResolvedValue({ tasks: [task("t-d1", 1), task("t-d2", 0)], nextCursor: null });
    view(`?edited=${mode}`);
    await pick();
    const list = screen.getByRole("list", { name: "Edited videos" });
    expect(within(list).getByText("Ready to send")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Status of Hero" })).toBeNull();
  });

  it("is a word, not a control, for someone who may not change the task or when there is none", async () => {
    mocks.api.listTasks.mockResolvedValue({ tasks: [task("t-d2", 0, { _perm: { actions: ["view"] } })], nextCursor: null });
    mocks.api.listEdited.mockResolvedValue({ items: [video("d1", "Hero", { taskId: null, editor: null }), planned], nextCursor: null });
    view();
    expect(await screen.findByText("No editor")).toBeTruthy();
    await waitFor(() => expect(mocks.api.listTasks).toHaveBeenCalled());
    expect(screen.queryByRole("combobox", { name: /^Status of/ })).toBeNull();
  });
});

describe("someone here only through a task", () => {
  beforeEach(() => {
    mocks.api.getCurrentWorkspace.mockResolvedValue(studio(["view_studio"]));
    mocks.api.getProjectWorkspace.mockResolvedValue(
      header({ path: [], people: [], peopleCount: 0, canManageShares: false, project: { ...header().project, _perm: { actions: ["view", "upload", "view_members"] } } }),
    );
    mocks.api.listEdited.mockResolvedValue({ items: [video("d1", "Hero", { _perm: { actions: ["view", "upload"], rowVersion: 1 } })], nextCursor: null });
  });

  it("sees the project by its name alone: no tree, no place, no people, no Members or Shares", async () => {
    view();
    expect(await screen.findByRole("link", { name: /Hero/ })).toBeTruthy();
    expect(crumbs()).toBe("Brand film");
    expect(screen.queryByRole("tree")).toBeNull();
    expect(screen.queryByRole("link", { name: "Acme" })).toBeNull();
    for (const name of ["Share", "New video"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Members/ })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Project views" })).toBeNull();
    // They may add a file, so that is the one button.
    expect(screen.getByRole("button", { name: "Upload" })).toBeTruthy();
    expect((await more()).map((item) => item.textContent)).not.toContain("Members");
    expect(document.body.textContent).not.toContain("Spring launch");
    expect(mocks.api.listMembers).not.toHaveBeenCalled();
  });
});

it("a project one does not have offers to ask for it, and names nothing", async () => {
  mocks.api.getProjectWorkspace.mockRejectedValue(new ApiClientError(404, "NOT_FOUND", "raw"));
  mocks.api.listProjects.mockResolvedValue({ projects: [], nextCursor: null, _perm: { actions: ["request_project_access"] } });
  view();
  expect(await screen.findByRole("button", { name: "Request access" })).toBeTruthy();
  expect(crumbs()).toBe("Not available");
  expect(mocks.api.listEdited).not.toHaveBeenCalled();
});

describe("Edited", () => {
  it("opens the review page of a cut, and the task of a planned one", async () => {
    view();
    expect((await screen.findByRole("link", { name: /Hero/ })).getAttribute("href")).toBe("/projects/p1/videos/v-d1");
    expect(screen.getByRole("link", { name: /Teaser/ }).getAttribute("href")).toBe("/tasks?project=p1&task=t-d2");
    expect(screen.getByText("With the client")).toBeTruthy();
    expect(screen.getByText("Planned")).toBeTruthy();
  });

  it("offers for a video and for the section only what the server allows", async () => {
    const menu = async (title: string) => {
      fireEvent.keyDown(await screen.findByRole("button", { name: `Actions for ${title}` }), { key: "Enter" });
      const names = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      return names.join();
    };
    mocks.api.getProjectWorkspace.mockResolvedValue(header({ project: { ...header().project, _perm: { actions: ["view"] } }, canManageShares: false }));
    mocks.api.listEdited.mockResolvedValue({
      items: [
        video("d1", "Hero", { _perm: { actions: ["view", "archive"], rowVersion: 1 } }),
        video("d3", "Trailer", { _perm: { actions: ["view"], rowVersion: 1 } }),
      ],
      nextCursor: null,
    });
    view();
    const hero = await menu("Hero");
    expect(hero).toContain("Archive");
    for (const name of ["Rename", "Delete", "Change group", "Upload"]) expect(hero).not.toContain(name);
    expect(await menu("Trailer")).not.toMatch(/Archive|Rename|Delete|Change group|Upload/);
    expect(await menu("Edited")).not.toMatch(/New group|Remove group|Share/);
    for (const name of ["New video", "Upload videos", "Upload"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("reads the next page when asked, and keeps the first", async () => {
    mocks.api.listEdited.mockImplementation(async (_id: string, { cursor }: { cursor?: string }) =>
      cursor ? { items: [video("d9", "Trailer")], nextCursor: null } : { items: [video("d1", "Hero")], nextCursor: "next" },
    );
    view();
    await screen.findByRole("link", { name: /Hero/ });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByRole("link", { name: /Trailer/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Hero/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("leaves the client to the header, on every video", async () => {
    view();
    const grid = await screen.findByRole("list", { name: "Edited videos" });
    expect(within(grid).queryByText("Acme")).toBeNull();
    expect(within(grid).getAllByText("Priya")).toHaveLength(2);
    expect(within(grid).getAllByRole("listitem").every((card) => card.hasAttribute("data-tonal-panel"))).toBe(true);
  });

  it("says that an internally approved video is ready to send, and finds those", async () => {
    const ready = video("d9", "Approved cut", { taskId: null, status: { source: "review", key: "ready_to_send", label: "Ready to send" } });
    mocks.api.listEdited.mockResolvedValue({ items: [ready], nextCursor: null });
    view();
    const grid = await screen.findByRole("list", { name: "Edited videos" });
    expect(within(grid).getByText("Ready to send")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), { target: { value: "ready_to_send" } });
    await waitFor(() => expect(mocks.api.listEdited.mock.lastCall![1]).toMatchObject({ status: "ready_to_send" }));
  });

  it("asks the server for a filter, keeps it in the address and has none for archived ones", async () => {
    const onUrlUpdate = view();
    const status = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Status" });
    expect([...status.options].map((option) => option.value)).not.toContain("archived");
    fireEvent.change(status, { target: { value: "in_review" } });
    await waitFor(() => expect(mocks.api.listEdited.mock.lastCall![1]).toMatchObject({ status: "in_review" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Editor" }), { target: { value: "me" } });
    await waitFor(() => expect(mocks.api.listEdited.mock.lastCall![1]).toMatchObject({ status: "in_review", assigneeId: "me" }));
    expect(onUrlUpdate.mock.lastCall![0].queryString).toBe("?status=in_review&editor=me");
    for (const [, query] of mocks.api.listEdited.mock.calls) expect(query).not.toHaveProperty("archived");
  });

  const openNewVideo = async () => {
    view();
    fireEvent.click(await screen.findByRole("button", { name: "New video" }));
    return screen.getByRole("dialog");
  };
  const attach = (...names: string[]) => fireEvent.change(screen.getByLabelText("Video files (optional)"), { target: { files: names.map((name) => file(name)) } });

  it("uploads one file with a name alone as that video", async () => {
    mocks.uploadFile.mockResolvedValue({ kind: "version" });
    await openNewVideo();
    attach("Reel 4.mp4");
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe("Reel 4");
    fireEvent.click(screen.getByRole("button", { name: "Create video" }));
    await waitFor(() =>
      expect(mocks.uploadFile.mock.lastCall![0].target).toEqual({ intent: "new_deliverable", projectId: "p1", newDeliverableName: "Reel 4", folderName: null }),
    );
    expect(mocks.api.planVideo).not.toHaveBeenCalled();
  });

  it("plans one file with a description, then uploads it as the first version", async () => {
    mocks.uploadFile.mockResolvedValue({ kind: "version" });
    mocks.api.planVideo.mockResolvedValue({ deliverableId: "d5", taskId: "t5" });
    await openNewVideo();
    attach("cut.mp4");
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Warm" } });
    fireEvent.click(screen.getByRole("button", { name: "Create video" }));
    await waitFor(() => expect(mocks.uploadFile.mock.lastCall![0].target).toEqual({ intent: "new_version", projectId: "p1", targetDeliverableId: "d5" }));
    expect(mocks.api.planVideo).toHaveBeenCalledWith("p1", expect.objectContaining({ name: "cut", description: "Warm" }), expect.any(String));
  });

  it("keeps the planned video and says so when its first file does not upload", async () => {
    mocks.uploadFile.mockRejectedValue(new Error("offline"));
    mocks.api.planVideo.mockResolvedValue({ deliverableId: "d5", taskId: "t5" });
    await openNewVideo();
    attach("cut.mp4");
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Warm" } });
    fireEvent.click(screen.getByRole("button", { name: "Create video" }));
    expect(await screen.findByText("0 uploaded, 1 failed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show files" }));
    expect(screen.getByText("Not uploaded")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry cut.mp4" })).toBeTruthy();
    expect(mocks.api.planVideo).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ message: "Video created." }));
    expect(screen.queryByRole("dialog", { name: "New video" })).toBeNull();
  });

  it("makes a video of each of several files, and asks only for their group", async () => {
    mocks.uploadFile.mockResolvedValue({ kind: "version" });
    const dialog = await openNewVideo();
    attach("A.mp4", "B.mp4");
    expect(within(dialog).queryByLabelText("Name")).toBeNull();
    expect(within(dialog).queryByLabelText("Description")).toBeNull();
    expect(dialog.textContent).toContain("Only the group applies to them.");
    fireEvent.click(screen.getByRole("button", { name: "Upload 2 videos" }));
    await waitFor(() => expect(mocks.uploadFile.mock.calls.map(([call]) => call.target.newDeliverableName).sort()).toEqual(["A", "B"]));
    expect(mocks.api.planVideo).not.toHaveBeenCalled();
  });

  it("offers no file to someone who may plan a video and not upload one", async () => {
    mocks.api.getProjectWorkspace.mockResolvedValue(header({ project: { ...header().project, _perm: { actions: ["view", "create_task"] } } }));
    await openNewVideo();
    expect(screen.queryByLabelText("Video files (optional)")).toBeNull();
  });

  it("plans a video with its editor, and leaves the clients out of the choice", async () => {
    mocks.api.planVideo.mockResolvedValue({});
    view();
    fireEvent.click(await screen.findByRole("button", { name: "New video" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Reel 4" } });
    const editor = screen.getByLabelText<HTMLSelectElement>("Editor", { selector: "[role=dialog] select" });
    await waitFor(() => expect([...editor.options].map((option) => option.textContent)).toEqual(["Nobody yet", "Priya"]));
    fireEvent.change(editor, { target: { value: "u1" } });
    fireEvent.click(screen.getByRole("button", { name: "Create video" }));
    await waitFor(() =>
      expect(mocks.api.planVideo).toHaveBeenCalledWith("p1", expect.objectContaining({ name: "Reel 4", assigneeId: "u1" }), expect.any(String)),
    );
  });

  it("renames, regroups, archives and deletes with the version it was shown", async () => {
    for (const call of ["updateVideoAsset", "archiveVideoAsset", "deleteVideoAsset"] as const) mocks.api[call].mockResolvedValue({});
    view();
    await choose("Hero", "Rename");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Hero 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(mocks.api.updateVideoAsset).toHaveBeenCalledWith("d1", { title: "Hero 2" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await choose("Hero", "Change group…");
    fireEvent.change(screen.getByLabelText("Group", { selector: "[role=dialog] select" }), { target: { value: "Reels" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.api.updateVideoAsset).toHaveBeenCalledWith("d1", { folderName: "Reels" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await choose("Hero", "Archive");
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(mocks.api.archiveVideoAsset).toHaveBeenCalledWith("d1", 7));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await choose("Hero", "Delete");
    // It is kept: Recently deleted brings it back.
    expect(screen.getByRole("dialog").textContent).toContain("You can restore it from Recently deleted for 30 days.");
    expect(screen.getByRole("dialog").textContent).not.toMatch(/undone/);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mocks.api.deleteVideoAsset).toHaveBeenCalledWith("d1"));
  });

  it("downloads and deletes single versions", async () => {
    mocks.api.deleteVideoVersion.mockResolvedValue({});
    const version = (n: number) => ({
      id: `v${n}`,
      versionNumber: n,
      fileSizeBytes: 5 * 1024 * 1024,
      transcodeStatus: "ready",
      isClientVisible: n === 1,
      createdAt: "2026-12-01T00:00:00Z",
      _perm: { actions: ["download", "delete_version"] },
    });
    mocks.api.getVideoVersionDetail.mockResolvedValue({ asset: { id: "d1" }, version: version(2), versions: [version(2), version(1)] });
    view();
    await choose("Hero", "Versions…");
    expect(await screen.findByRole("button", { name: "Download version 1" })).toBeTruthy();
    expect(screen.getAllByText("5.0 MB")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Delete version 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete version 2" }));
    await waitFor(() => expect(mocks.api.deleteVideoVersion).toHaveBeenCalledWith("v2"));
  });

  it("takes videos that are dropped, each as a video of the chosen group", async () => {
    mocks.uploadFile.mockResolvedValue({ kind: "version" });
    view("?group=Reels");
    const section = await screen.findByRole("region", { name: "Edited" });
    fireEvent.drop(section, { dataTransfer: fromDisk({ "Reel 9.mp4": file("Reel 9.mp4") }) });
    await waitFor(() =>
      expect(mocks.uploadFile.mock.lastCall![0].target).toEqual({
        intent: "new_deliverable",
        projectId: "p1",
        newDeliverableName: "Reel 9",
        folderName: "Reels",
      }),
    );
  });

  it("uploads the next version of a video, and the first of a planned one", async () => {
    mocks.pickFiles.mockImplementation((_options, onPicked: (files: File[]) => void) => onPicked([file("cut.mp4")]));
    mocks.uploadFile.mockResolvedValue({ kind: "version" });
    view();
    for (const [title, action, id] of [["Hero", "Upload new version…", "d1"], ["Teaser", "Upload first version…", "d2"]] as const) {
      await choose(title, action);
      await waitFor(() =>
        expect(mocks.uploadFile.mock.lastCall![0].target).toEqual({ intent: "new_version", projectId: "p1", targetDeliverableId: id }),
      );
    }
  });

  it("refuses a drop from someone who may not upload here", async () => {
    mocks.api.getProjectWorkspace.mockResolvedValue(header({ project: { ...header().project, _perm: { actions: ["view"] } } }));
    view();
    const section = await screen.findByRole("region", { name: "Edited" });
    expect(screen.queryByRole("button", { name: "Upload" })).toBeNull();
    fireEvent.drop(section, { dataTransfer: fromDisk({ "a.mp4": file("a.mp4") }) });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ message: "You cannot upload videos to this project." })));
    expect(mocks.uploadFile).not.toHaveBeenCalled();
  });

  it("keeps groups: makes one, and removes the one that is chosen", async () => {
    mocks.api.createProjectFolder.mockResolvedValue({ folder: { id: "g2", name: "Cutdowns" } });
    mocks.api.deleteProjectFolder.mockResolvedValue({});
    view("?group=Reels");
    await waitFor(() => expect(mocks.api.listEdited.mock.lastCall![1]).toMatchObject({ group: "Reels" }));
    await choose("Edited", "New group…");
    fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "Cutdowns" } });
    fireEvent.click(screen.getByRole("button", { name: "Create group" }));
    await waitFor(() => expect(mocks.api.createProjectFolder).toHaveBeenCalledWith("p1", "Cutdowns"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.change(screen.getByRole("combobox", { name: "Group" }), { target: { value: "Reels" } });
    await choose("Edited", "Remove group Reels");
    await waitFor(() => expect(mocks.api.deleteProjectFolder).toHaveBeenCalledWith("p1", "g1"));
  });

  it("brings an archived video back from a panel of its own", async () => {
    mocks.api.unarchiveVideoAsset.mockResolvedValue({});
    view();
    await screen.findByRole("link", { name: /Hero/ });
    mocks.api.listProjectVideos.mockResolvedValue({
      assets: [{ id: "d9", title: "Old cut", versions: [{ id: "v9" }], _perm: { actions: ["unarchive"], rowVersion: 2 } }],
      nextCursor: null,
      folderCounts: { all: 2, unfiled: 1, archived: 1, folders: [] },
    });
    await choose("Edited", "Archived videos");
    const panel = await screen.findByRole("complementary", { name: "Archived videos" });
    fireEvent.click(await within(panel).findByRole("button", { name: "Unarchive Old cut" }));
    await waitFor(() => expect(mocks.api.unarchiveVideoAsset).toHaveBeenCalledWith("d9", 2));
  });

  it("says when there is nothing, and when nothing matches", async () => {
    mocks.api.listEdited.mockResolvedValue({ items: [], nextCursor: null });
    view();
    expect(await screen.findByText("No videos yet.")).toBeTruthy();
    cleanup();
    view("?status=approved");
    expect(await screen.findByText("No videos match.")).toBeTruthy();
  });
});

describe("how the edited videos are shown", () => {
  const press = (name: string) => fireEvent.click(within(screen.getByRole("group", { name: "View" })).getByRole("button", { name }));
  const isRows = async () => (await screen.findByRole("list", { name: "Edited videos" })).querySelector("[data-row-target]") !== null;

  it("is pictures, until the person chooses rows; then it is rows the next time too", async () => {
    const onUrlUpdate = view();
    expect(await isRows()).toBe(false);
    press("List");
    expect(await isRows()).toBe(true);
    await waitFor(() => expect(onUrlUpdate.mock.lastCall![0].queryString).toBe("?edited=list"));
    await waitFor(() => expect(saved).toEqual({ edited: { lens: "list" } }));
    cleanup();
    view();
    expect(await isRows()).toBe(true);
  });

  it("is not shown before it is known how", async () => {
    saved = { edited: { lens: "list" } };
    const { serve, settle, release } = holdView(saved, "edited");
    mocks.request.mockImplementation(serve);
    view();
    await waitFor(() => expect(mocks.api.listEdited).toHaveBeenCalled());
    await settle();
    expect(screen.queryByRole("list", { name: "Edited videos" })).toBeNull();
    await release();
    expect(await isRows()).toBe(true);
  });

  it("has the status to choose beside the link of the row, not inside it", async () => {
    saved = { edited: { lens: "list" } };
    mocks.api.listTasks.mockResolvedValue({ tasks: [task("t-d2", 0)], nextCursor: null });
    view();
    const status = await screen.findByRole("combobox", { name: "Status of Teaser" });
    expect(status.closest("a, button")).toBeNull();
    expect(status.closest("li")!.querySelector("a")!.textContent).toContain("Teaser");
  });

  it("is what the address says, also when that is the usual", async () => {
    saved = { edited: { lens: "list" } };
    const onUrlUpdate = view("?edited=grid");
    expect(await isRows()).toBe(false);
    press("List");
    await isRows();
    press("Grid");
    await waitFor(() => expect(onUrlUpdate.mock.lastCall![0].queryString).toBe("?edited=grid"));
  });
});
