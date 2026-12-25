/** The panel of one task (K2): what may be changed of it, its files and the team's comments. */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskInspector } from "@/components/tasks/task-inspector";
import type { WorkflowStatusRow, WorkspaceMemberRow, WorkspaceTaskRow } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const READ_ONLY = "This workspace is read-only. Contact your workspace owner.";
const STATUSES = [
  ["todo", "To do", "backlog"],
  ["doing", "In progress", "in_progress"],
  ["review", "In review", "in_review"],
  ["done", "Delivered", "delivered"],
].map(([id, label, systemCategory]) => ({ id, label, color: "#888888", systemCategory, isDefault: false })) as WorkflowStatusRow[];
const PEOPLE = [{ id: "m1", userId: "u1", name: "Priya", role: "editor" }] as WorkspaceMemberRow[];
const EDITOR = { actions: ["view", "update"] };
const MANAGER = { actions: ["view", "update", "delete", "assign", "archive"], denied: { deliver: "state", reopen: "state" } };

const taskOf = (extra: object = {}) =>
  ({
    id: "t1",
    title: "Cut the hero",
    projectId: "p1",
    projectName: "Brand film",
    description: "Nine by sixteen",
    statusId: "todo",
    statusLabel: "To do",
    systemCategory: "backlog",
    assigneeId: "u9",
    assigneeName: "Rohan",
    priority: "high",
    dueAt: "2026-08-14T23:59:59.000Z",
    rowVersion: 5,
    _perm: MANAGER,
    ...extra,
  }) as unknown as WorkspaceTaskRow;

const calls = { onClose: vi.fn(), onUpdate: vi.fn(), onDelete: vi.fn() };
const show = (extra: object = {}) =>
  renderWithTooltips(<TaskInspector task={taskOf(extra)} statuses={STATUSES} people={PEOPLE} readOnly={READ_ONLY} {...calls} />);

beforeEach(() => {
  for (const call of Object.values(calls)) call.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("what may be changed", () => {
  it("offers the statuses that the board would take, and says why not the others", () => {
    show();
    const status = screen.getByRole<HTMLSelectElement>("combobox", { name: "Status" });
    expect([...status.options].map((option) => [option.textContent, option.disabled])).toEqual([
      ["To do", false],
      ["In progress", false],
      ["In review (Set by the review flow)", true],
      ["Delivered (Only an approved task can be delivered)", true],
    ]);
    fireEvent.change(status, { target: { value: "doing" } });
    expect(calls.onUpdate).toHaveBeenCalledWith({ statusId: "doing" });
  });

  it("sends a delivered task to the board to be reopened, where the reason is asked for", () => {
    show({ statusId: "done", systemCategory: "delivered", _perm: { actions: ["view", "update", "reopen"] } });
    const options = [...screen.getByRole<HTMLSelectElement>("combobox", { name: "Status" }).options];
    expect(options[1]!.textContent).toBe("In progress (Reopen it on the board)");
    expect(options[1]!.disabled).toBe(true);
  });

  it("names the assignee to who may not assign, with nothing to press", () => {
    show({ _perm: EDITOR });
    expect(screen.queryByRole("combobox", { name: "Assignee" })).toBeNull();
    expect(screen.getByText("Rohan")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Priority" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete task" })).toBeNull();
  });

  it("changes the assignee, the priority and the deadline", () => {
    show();
    fireEvent.change(screen.getByRole("combobox", { name: "Assignee" }), { target: { value: "u1" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Assignee" }), { target: { value: "" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Priority" }), { target: { value: "low" } });
    fireEvent.change(screen.getByLabelText("Deadline"), { target: { value: "2026-08-20" } });
    expect(calls.onUpdate.mock.calls.map(([patch]) => patch)).toEqual([
      { assigneeId: "u1" },
      { assigneeId: null },
      { priority: "low" },
      { dueAt: "2026-08-20T23:59:59.000Z" },
    ]);
  });

  it("is only read by who may not change it", () => {
    show({ _perm: { actions: ["view"] } });
    expect(screen.queryAllByRole("combobox")).toEqual([]);
    expect(screen.queryAllByRole("textbox", { name: /Title|notes/ })).toEqual([]);
    for (const text of ["To do", "Rohan", "High", "14 Aug", "Nine by sixteen"]) expect(screen.getByText(new RegExp(text))).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save notes" })).toBeNull();
  });

  it("says why nothing can be changed in a workspace that is read-only", async () => {
    show({ _perm: { actions: ["view"], denied: { update: "read_only", assign: "read_only", delete: "read_only" } } });
    const status = screen.getByRole("button", { name: "Status: To do" });
    expect(status.getAttribute("aria-disabled")).toBe("true");
    for (const name of ["Save notes", "Delete task"]) {
      const button = screen.getByRole("button", { name });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(button);
    }
    expect(calls.onUpdate).not.toHaveBeenCalled();
    expect(calls.onDelete).not.toHaveBeenCalled();
    fireEvent.focus(status);
    expect((await screen.findByRole("tooltip")).textContent).toContain(READ_ONLY);
  });
});

describe("its words", () => {
  it("are saved together, once there is something to save", async () => {
    show();
    const save = screen.getByRole("button", { name: "Save notes" });
    fireEvent.click(save);
    expect(calls.onUpdate).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: " Cut the hero v2 " } });
    fireEvent.change(screen.getByLabelText("Brief and notes"), { target: { value: "  " } });
    fireEvent.click(save);
    await waitFor(() => expect(calls.onUpdate).toHaveBeenCalledWith({ title: "Cut the hero v2", description: null }));
  });
});

it("closes, and names the task and its project", () => {
  const { container } = show();
  expect(within(container).getByRole("heading", { name: "Cut the hero" })).toBeTruthy();
  expect(screen.getByText("Brand film")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close task" }));
  expect(calls.onClose).toHaveBeenCalled();
});
