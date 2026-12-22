/** `/tasks`: the board and list that were on the project page and on `/projects` (MASTER-EXECUTION-PLAN §6). */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TasksPage } from "@/components/tasks/tasks-page";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: {
    getCurrentWorkspace: vi.fn(),
    getKanbanBoard: vi.fn(),
    listTasks: vi.fn(),
    listWorkflowStatuses: vi.fn(),
    listProjects: vi.fn(),
    listMembers: vi.fn(),
    getProject: vi.fn(),
    createTask: vi.fn(),
    updateTask: vi.fn(),
    moveTask: vi.fn(),
    deleteTask: vi.fn(),
  },
  toast: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.toast }) }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children, inspector }: { children: React.ReactNode; inspector?: React.ReactNode }) => (
    <div>
      {children}
      {inspector ? <aside aria-label="Details">{inspector}</aside> : null}
    </div>
  ),
}));

const status = (id: string, label: string, extra = {}) => ({ id, label, color: "#888888", systemCategory: id, isDefault: false, ...extra });
const STATUSES = [status("todo", "To do", { isDefault: true }), status("doing", "In progress")];
const task = (id: string, title: string, extra = {}) => ({
  id,
  title,
  projectId: "p1",
  projectName: "Brand film",
  description: null,
  statusId: "todo",
  statusLabel: "To do",
  statusColor: "#888888",
  systemCategory: "todo",
  assigneeId: null,
  assigneeName: null,
  priority: "medium",
  dueAt: null,
  rowVersion: 5,
  _perm: { actions: ["view", "update", "delete", "assign"] },
  ...extra,
});
const board = (todo: object[], doing: object[] = []) => ({
  statuses: STATUSES,
  columns: {
    todo: { tasks: todo, totalCount: todo.length, hasMore: false },
    doing: { tasks: doing, totalCount: doing.length, hasMore: false },
  },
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
  const { api } = mocks;
  api.getCurrentWorkspace.mockResolvedValue({ workspace: { name: "W" }, actor: {}, _perm: { actions: ["view_studio"] } });
  api.getKanbanBoard.mockResolvedValue(board([task("t1", "Cut the hero")]));
  api.listTasks.mockResolvedValue({ tasks: [task("t1", "Cut the hero")], hasMore: false, nextCursor: null });
  api.listWorkflowStatuses.mockResolvedValue({ statuses: STATUSES });
  api.listProjects.mockResolvedValue({
    projects: [{ id: "p1", name: "Brand film" }, { id: "p2", name: "Podcast" }],
    nextCursor: null,
    _perm: { actions: ["view_team"] },
  });
  api.listMembers.mockResolvedValue({
    members: [{ id: "m1", userId: "u1", name: "Priya", role: "editor" }, { id: "m2", userId: "u2", name: "Sofia", role: "client_reviewer" }],
    nextCursor: null,
  });
  api.getProject.mockResolvedValue({ project: { id: "p1", name: "Brand film", _perm: { actions: ["create_task", "assign"] } }, statuses: STATUSES });
  for (const call of ["createTask", "updateTask", "moveTask", "deleteTask"] as const) api[call].mockResolvedValue({});
});

const view = (search = "") => {
  const onUrlUpdate = vi.fn();
  renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} onUrlUpdate={onUrlUpdate} hasMemory>
      <TasksPage />
    </NuqsTestingAdapter>,
  );
  return onUrlUpdate;
};
const card = (title: string) => screen.findByRole("button", { name: new RegExp(title) });
const details = () => screen.findByRole("complementary", { name: "Details" });
/** Drops a card on the column that has this name. */
const drag = async (title: string, column: string) => {
  fireEvent.dragStart(await card(title));
  fireEvent.drop(screen.getByText(column));
};

describe("what is shown", () => {
  it("has the tasks of every project, each with its project, and no way to add one", async () => {
    view();
    expect((await card("Cut the hero")).textContent).toContain("Brand film");
    expect(mocks.api.getKanbanBoard).toHaveBeenCalledWith({});
    expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add task to/ })).toBeNull();
  });

  it("filters by project, priority and person on the server, in the address", async () => {
    const onUrlUpdate = view();
    await card("Cut the hero");
    await waitFor(() => expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Project" }).options).toHaveLength(3));
    fireEvent.change(screen.getByRole("combobox", { name: "Project" }), { target: { value: "p1" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Priority" }), { target: { value: "urgent" } });
    const people = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Assignee" });
    expect([...people.options].map((option) => option.textContent)).toEqual(["All assignees", "Priya"]);
    fireEvent.change(people, { target: { value: "u1" } });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search tasks" }), { target: { value: " hero " } });
    await waitFor(() =>
      expect(mocks.api.getKanbanBoard).toHaveBeenLastCalledWith({ projectId: "p1", priority: "urgent", assigneeId: "u1", search: "hero" }),
    );
    expect(onUrlUpdate.mock.lastCall![0].queryString).toBe("?project=p1&priority=urgent&assignee=u1");
    expect(screen.getByRole("link", { name: "Export CSV" }).getAttribute("href")).toContain("projectId=p1");
  });

  it("has the list too, a page at a time", async () => {
    mocks.api.listTasks.mockImplementation(async ({ cursor }: { cursor?: string }) =>
      cursor
        ? { tasks: [task("t2", "Grade")], hasMore: false, nextCursor: null }
        : { tasks: [task("t1", "Cut the hero")], hasMore: true, nextCursor: "next" },
    );
    const onUrlUpdate = view();
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "List" }), { button: 0 });
    await card("Cut the hero");
    expect(onUrlUpdate.mock.lastCall![0].queryString).toBe("?view=list");
    fireEvent.click(screen.getByRole("button", { name: "Load more tasks" }));
    expect(await card("Grade")).toBeTruthy();
    expect(await card("Cut the hero")).toBeTruthy();
  });

  it("offers to ask for a project that is not theirs, and names nothing", async () => {
    mocks.api.listProjects.mockResolvedValue({ projects: [], nextCursor: null, _perm: { actions: ["request_project_access"] } });
    mocks.api.getKanbanBoard.mockRejectedValue(new ApiClientError(404, "NOT_FOUND", "raw"));
    mocks.api.getProject.mockRejectedValue(new ApiClientError(404, "NOT_FOUND", "raw"));
    view("?project=p9");
    expect(await screen.findByRole("button", { name: "Request access" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
  });

  it("is a page that is not there when the server refuses it", async () => {
    for (const call of ["getKanbanBoard", "listProjects"] as const) mocks.api[call].mockRejectedValue(new ApiClientError(403, "FORBIDDEN", "raw"));
    view();
    expect(await screen.findByText("This page is not available to you.", {}, { timeout: 3000 })).toBeTruthy();
    expect(mocks.api.listMembers).not.toHaveBeenCalled();
  });
});

describe("a task", () => {
  it("opens from its address, also when no column in view has it", async () => {
    mocks.api.listTasks
      .mockResolvedValueOnce({ tasks: [task("t1", "Cut the hero")], hasMore: true, nextCursor: "next" })
      .mockResolvedValueOnce({ tasks: [task("t77", "Teaser", { description: "Nine by sixteen" })], hasMore: false, nextCursor: null });
    view("?project=p1&task=t77");
    expect(await within(await details()).findByDisplayValue("Teaser")).toBeTruthy();
    expect(mocks.api.listTasks).toHaveBeenLastCalledWith({ projectId: "p1", cursor: "next", limit: 100 });
  });

  it("says when it is gone, and goes away", async () => {
    view("?task=t0");
    const panel = await details();
    expect(panel.textContent).toContain("This task is not here.");
    fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
  });

  it("saves its words, and sends the version it was shown with a new status", async () => {
    view();
    fireEvent.click(await card("Cut the hero"));
    const panel = await details();
    fireEvent.change(within(panel).getByLabelText("Title"), { target: { value: "Cut the hero v2" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Save notes" }));
    await waitFor(() => expect(mocks.api.updateTask).toHaveBeenCalledWith("t1", { title: "Cut the hero v2", description: null }));
    fireEvent.keyDown(within(panel).getByRole("combobox", { name: "Status" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "In progress" }));
    await waitFor(() => expect(mocks.api.updateTask).toHaveBeenLastCalledWith("t1", { statusId: "doing", expectedRowVersion: 5 }));
  });

  it("closes when it is deleted", async () => {
    view("?task=t1");
    fireEvent.click(within(await details()).getByRole("button", { name: "Delete task" }));
    await waitFor(() => expect(mocks.api.deleteTask).toHaveBeenCalledWith("t1"));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
  });
});

describe("moving a card", () => {
  it("shows it at once and sends the version it was shown", async () => {
    let finish!: (value: unknown) => void;
    mocks.api.moveTask.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    view("?task=t1");
    const panel = await details();
    await drag("Cut the hero", "In progress");
    await waitFor(() => expect(within(panel).getByRole("combobox", { name: "Status" }).textContent).toBe("In progress"));
    expect(mocks.api.moveTask).toHaveBeenCalledWith("t1", { statusId: "doing", position: 0, expectedRowVersion: 5 });
    expect(mocks.toast).not.toHaveBeenCalled();
    finish({});
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "Moved to In progress.", tone: "success" }));
  });

  it("puts it back when the review flow owns the column", async () => {
    mocks.api.moveTask.mockRejectedValue(new ApiClientError(409, "SYSTEM_TRANSITION", "raw"));
    view("?task=t1");
    const panel = await details();
    await drag("Cut the hero", "In progress");
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        message: "This column is set by the review flow. Request a review on the deliverable instead.",
        tone: "urgent",
      }),
    );
    expect(within(panel).getByRole("combobox", { name: "Status" }).textContent).toBe("To do");
    expect(mocks.api.getKanbanBoard).toHaveBeenCalledTimes(1);
  });

  it("reads the board again when someone else was first", async () => {
    mocks.api.moveTask.mockRejectedValue(new ApiClientError(409, "STALE_RESOURCE", "raw"));
    view();
    await drag("Cut the hero", "In progress");
    await waitFor(() => expect(mocks.api.getKanbanBoard).toHaveBeenCalledTimes(2));
  });

  it("does nothing for someone who may not change it", async () => {
    mocks.api.getKanbanBoard.mockResolvedValue(board([task("t1", "Cut the hero", { _perm: { actions: ["view"] } })]));
    view();
    await drag("Cut the hero", "In progress");
    expect(mocks.api.moveTask).not.toHaveBeenCalled();
  });
});

describe("a new task", () => {
  it("goes into the column whose + was used, for someone on the team", async () => {
    view("?project=p1");
    fireEvent.click(await screen.findByRole("button", { name: "Add task to In progress" }));
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Grade" } });
    fireEvent.change(await within(dialog).findByLabelText("Assignee"), { target: { value: "u1" } });
    fireEvent.change(within(dialog).getByLabelText("Priority"), { target: { value: "high" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create task" }));
    await waitFor(() =>
      expect(mocks.api.createTask).toHaveBeenCalledWith({
        projectId: "p1",
        title: "Grade",
        description: null,
        statusId: "doing",
        assigneeId: "u1",
        priority: "high",
        dueAt: null,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("goes into the usual column from the button of the page, and names nobody without the right to assign", async () => {
    mocks.api.getProject.mockResolvedValue({ project: { id: "p1", name: "Brand film", _perm: { actions: ["create_task"] } } });
    view("?project=p1");
    fireEvent.click(await screen.findByRole("button", { name: "New task" }));
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    expect(within(dialog).getByLabelText<HTMLSelectElement>("Status").value).toBe("todo");
    expect(within(dialog).queryByLabelText("Assignee")).toBeNull();
  });

  it("is not offered to someone who may not make one", async () => {
    mocks.api.getProject.mockResolvedValue({ project: { id: "p1", name: "Brand film", _perm: { actions: ["view"] } } });
    view("?project=p1");
    await card("Cut the hero");
    await waitFor(() => expect(mocks.api.getProject).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add task to/ })).toBeNull();
  });
});
