/** The panel of one task (K2): what may be changed of it, its files and the team's comments. */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskInspector } from "@/components/tasks/task-inspector";
import { ApiClientError, type WorkflowStatusRow, type WorkspaceMemberRow, type WorkspaceTaskRow } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ request: vi.fn(), getProject: vi.fn(), add: vi.fn(), save: vi.fn(), toast: vi.fn(), pick: vi.fn() }));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiRequest: mocks.request, api: { ...actual.api, getProject: mocks.getProject } };
});
vi.mock("@/components/uploads/uploads-provider", () => ({ useUploadQueue: () => ({ add: mocks.add }) }));
vi.mock("@/lib/pick-files", () => ({ pickFiles: mocks.pick }));
vi.mock("@/lib/save-files", () => ({ saveFiles: mocks.save }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.toast }) }));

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

/** What the server has, by path without its query; anything else is an empty page. */
const answers: Record<string, unknown> = {};
beforeEach(() => {
  for (const path of Object.keys(answers)) delete answers[path];
  for (const mock of [mocks.add, mocks.save, mocks.toast, mocks.pick]) mock.mockReset();
  mocks.getProject.mockReset().mockResolvedValue({ project: { id: "p1", _perm: { actions: ["view"] } } });
  mocks.request.mockReset().mockImplementation(async (path: string) => answers[path.split("?")[0]!] ?? { comments: [], files: [], nextCursor: null });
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
    fireEvent.blur(screen.getByLabelText("Deadline"));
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

describe("its deadline", () => {
  const field = () => screen.getByLabelText<HTMLInputElement>("Deadline");
  const type = (...days: string[]) => {
    for (const value of days) fireEvent.change(field(), { target: { value } });
  };
  /** What a browser reports of a date with a part still missing: no value, as if it were empty, and bad input. */
  const halfTyped = () => {
    type("");
    Object.defineProperty(field(), "validity", { configurable: true, value: { badInput: true } });
  };
  const leave = () => fireEvent.blur(field());
  const enter = () => fireEvent.keyDown(field(), { key: "Enter" });
  const sent = () => calls.onUpdate.mock.calls.map(([patch]) => patch);

  it.each([
    ["is left", leave],
    ["has Enter pressed in it", enter],
    ["has Enter pressed in it and is left", () => [enter(), leave()]],
  ])("is saved once, whole, when the field %s", async (_name, done) => {
    show();
    type("0002-08-15", "0020-08-15", "0202-08-15", "2027-08-15");
    expect(sent()).toEqual([]);
    done();
    await waitFor(() => expect(sent()).toEqual([{ dueAt: "2027-08-15T23:59:59.000Z" }]));
  });

  it.each([
    ["with a part missing", halfTyped],
    ["in the year 202", () => type("0202-08-15")],
    ["in the year 1899", () => type("1899-12-31")],
    ["in the year 2101", () => type("2101-01-01")],
    ["in a year of five digits", () => type("20270-08-15")],
  ])("stays as it was when a date is abandoned %s", (_name, abandon) => {
    show();
    abandon();
    leave();
    expect(sent()).toEqual([]);
    expect(field().value).toBe("2026-08-14");
  });

  it("is not made up from a half-typed date where there was none", () => {
    show({ dueAt: null });
    halfTyped();
    leave();
    expect(sent()).toEqual([]);
    expect(field().value).toBe("");
  });

  it.each([
    ["left", leave],
    ["confirmed with Enter", enter],
  ])("is cleared when the field is emptied and %s", async (_name, done) => {
    show();
    type("");
    expect(sent()).toEqual([]);
    done();
    await waitFor(() => expect(sent()).toEqual([{ dueAt: null }]));
  });

  it("is not sent when it is what it was", () => {
    show();
    type("2027-08-15", "2026-08-14");
    leave();
    expect(sent()).toEqual([]);
  });

  it("follows what the server has", () => {
    const panel = (extra: object) => <TaskInspector task={taskOf(extra)} statuses={STATUSES} people={PEOPLE} readOnly={READ_ONLY} {...calls} />;
    const { rerender } = renderWithTooltips(panel({}));
    type("2027-08-15");
    rerender(panel({ title: "Another title" }));
    expect(field().value).toBe("2027-08-15");
    rerender(panel({ dueAt: "2026-09-01T23:59:59.000Z" }));
    expect(field().value).toBe("2026-09-01");
    type("2027-08-15");
    rerender(panel({ id: "t2", dueAt: "2026-09-01T23:59:59.000Z" }));
    expect(field().value).toBe("2026-09-01");
  });

  it("shows the saved day again when the server refused the new one, which can be tried again", async () => {
    show();
    type("2027-08-15");
    leave();
    // `onUpdate` says what went wrong and reads the task again; the task has not changed.
    await waitFor(() => expect(field().value).toBe("2026-08-14"));
    type("2027-08-15");
    leave();
    expect(sent()).toHaveLength(2);
  });

  describe("while a new day is on its way", () => {
    /** Each save is answered only when its turn is called. */
    const slowly = () => {
      const answers: (() => void)[] = [];
      calls.onUpdate.mockImplementation(() => new Promise<void>((resolve) => answers.push(resolve)));
      return answers;
    };

    it("is sent again when it is set back to what it was", async () => {
      const answers = slowly();
      show();
      type("2027-08-15");
      leave();
      type("2026-08-14");
      leave();
      expect(sent()).toEqual([{ dueAt: "2027-08-15T23:59:59.000Z" }, { dueAt: "2026-08-14T23:59:59.000Z" }]);
      // The same again is not.
      enter();
      leave();
      expect(sent()).toHaveLength(2);
      await act(async () => answers.forEach((answer) => answer()));
      expect(field().value).toBe("2026-08-14");
    });

    it("is sent again when it was being cleared, and when there was none", async () => {
      slowly();
      show();
      type("");
      leave();
      type("2026-08-14");
      leave();
      expect(sent()).toEqual([{ dueAt: null }, { dueAt: "2026-08-14T23:59:59.000Z" }]);
      cleanup();
      calls.onUpdate.mockClear();
      show({ dueAt: null });
      type("2027-08-15");
      leave();
      type("");
      leave();
      expect(sent()).toEqual([{ dueAt: "2027-08-15T23:59:59.000Z" }, { dueAt: null }]);
    });

    it("sends nothing for another task that is opened meanwhile, nor over a change of someone else's", () => {
      slowly();
      const panel = (extra: object) => <TaskInspector task={taskOf(extra)} statuses={STATUSES} people={PEOPLE} readOnly={READ_ONLY} {...calls} />;
      const { rerender } = renderWithTooltips(panel({}));
      type("2027-08-15");
      leave();
      rerender(panel({ dueAt: "2026-09-01T23:59:59.000Z" }));
      leave();
      rerender(panel({ id: "t2", dueAt: "2026-10-01T23:59:59.000Z" }));
      leave();
      expect(sent()).toHaveLength(1);
      // That task's own deadline can be set to the very day that is on its way for the first.
      type("2027-08-15");
      leave();
      expect(sent()).toHaveLength(2);
    });
  });
});

describe("deleting it", () => {
  const ask = async () => {
    const opener = screen.getByRole("button", { name: "Delete task" });
    opener.focus();
    fireEvent.click(opener);
    expect(calls.onDelete).not.toHaveBeenCalled();
    return screen.findByRole("dialog", { name: "Delete Cut the hero?" });
  };

  it("is asked first, and says that nothing brings it back", async () => {
    show();
    const dialog = await ask();
    expect(dialog.textContent).toContain("This permanently deletes the task and all its comments.");
    expect(dialog.textContent).toContain("They cannot be restored from Recently deleted.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete task" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.onDelete).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Cancel", (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))],
    ["Escape", (dialog: HTMLElement) => fireEvent.keyDown(dialog, { key: "Escape" })],
  ])("is called off with %s, back at the button", async (_name, callOff) => {
    show();
    callOff(await ask());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.onDelete).not.toHaveBeenCalled();
    expect(calls.onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete task" })));
  });

  it("is sent once, however often it is pressed", async () => {
    calls.onDelete.mockReturnValue(new Promise(() => {}));
    show();
    const dialog = await ask();
    const confirm = within(dialog).getByRole("button", { name: "Delete task" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(calls.onDelete).toHaveBeenCalledTimes(1);
  });

  it("is asked in the flat look, with targets of 44px on touch", async () => {
    show();
    const dialog = await ask();
    const drawn = [dialog, ...dialog.querySelectorAll("*")].map((element) => element.getAttribute("class") ?? "").join(" ");
    expect(drawn).not.toMatch(/rounded-(?!control\b)|\bshadow-|\bbg-card\b/);
    for (const button of within(dialog).getAllByRole("button")) expect(button.className).toMatch(/pointer-coarse:(min-h|size|min-w)-1[12]/);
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

describe("the comments", () => {
  const COMMENTS = "/api/v1/workspace/tasks/t1/comments";
  const comment = (id: string, text: string, extra: object = {}) => ({
    id,
    parentId: null,
    plainText: text,
    author: { kind: "member", name: "Priya", role: "editor" },
    createdAt: "2026-08-01T10:00:00.000Z",
    deleted: false,
    ...extra,
  });
  const list = () => screen.findByRole("list", { name: "Comments" });
  const posted = () => mocks.request.mock.calls.filter(([, init]) => init?.method === "POST").map(([path, init]) => [path, JSON.parse(init.body)]);
  const write = (text: string, kind: "comment" | "reply" = "comment") => {
    fireEvent.change(screen.getByRole("textbox", { name: kind === "reply" ? /^Reply/ : "Comment" }), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: `Post ${kind}` }));
  };

  it("are all there, however many pages, each answer under what it answers", async () => {
    mocks.request.mockImplementation(async (path: string) => {
      if (!path.startsWith(COMMENTS)) return { files: [], nextCursor: null };
      return path.includes("cursor=next")
        ? { comments: [comment("c3", "Done", { parentId: "c1", author: { kind: "member", name: "Rohan", role: "pm" } })], nextCursor: null }
        : { comments: [comment("c1", "Use take 4"), comment("c2", "New logo")], nextCursor: "next" };
    });
    show();
    const items = within(await list()).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Priya.*Use take 4.*Rohan.*Done/),
      expect.stringMatching(/^Rohan.*Done/),
      expect.stringMatching(/^Priya.*New logo/),
    ]);
  });

  it("say that there are none, and that only the team reads them", async () => {
    show();
    expect(await screen.findByText("No comments yet. Only the team sees them.")).toBeTruthy();
  });

  it("take a new one from whoever sees the task, and read the list again", async () => {
    show({ _perm: { actions: ["view"] } });
    await screen.findByText(/^No comments yet/);
    answers[COMMENTS] = { comments: [comment("c1", "Use take 4")], nextCursor: null };
    write("  Use take 4 ");
    expect(within(await list()).getByText("Use take 4")).toBeTruthy();
    expect(posted()).toEqual([[COMMENTS, { body: "Use take 4" }]]);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" }).value).toBe("");
  });

  it("take an answer to one, which can be called off, and leave alone what is being written below", async () => {
    answers[COMMENTS] = { comments: [comment("c1", "Use take 4")], nextCursor: null };
    show();
    const reply = within(await list()).getByRole("button", { name: "Reply to Priya" });
    const below = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
    fireEvent.change(below, { target: { value: "Half a thought" } });
    fireEvent.click(reply);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Reply to Priya" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel reply" }));
    expect(screen.queryByRole("textbox", { name: "Reply to Priya" })).toBeNull();
    expect(document.activeElement).toBe(reply);
    fireEvent.click(reply);
    write("Done", "reply");
    await waitFor(() => expect(posted()).toEqual([[COMMENTS, { body: "Done", parentId: "c1" }]]));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Reply to Priya" })).toBeNull());
    expect(below.isConnected && below.value).toBe("Half a thought");
  });

  it("keep the words that were not taken, and say why", async () => {
    show();
    await screen.findByText(/^No comments yet/);
    mocks.request.mockImplementation(async (_path: string, init?: object) => {
      if (init && "method" in init) throw new ApiClientError(404, "COMMENT_NOT_FOUND", "raw words of the server");
      return { comments: [], files: [], nextCursor: null };
    });
    write("Use take 4");
    expect((await screen.findByRole("alert")).textContent).toBe("That note is no longer available.");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" }).value).toBe("Use take 4");
  });

  it("send nothing that is empty, or in a workspace that is read-only", async () => {
    const { unmount } = show();
    write("   ");
    unmount();
    show({ _perm: { actions: ["view"], denied: { update: "read_only" } } });
    write("Use take 4");
    expect(screen.getByRole("button", { name: "Post comment" }).getAttribute("aria-disabled")).toBe("true");
    expect(posted()).toEqual([]);
  });

  it("can be asked for again when they could not be read", async () => {
    mocks.request.mockRejectedValue(new TypeError("Failed to fetch"));
    show();
    expect(await screen.findByText("Could not load the comments.")).toBeTruthy();
    answers[COMMENTS] = { comments: [comment("c1", "Use take 4")], nextCursor: null };
    mocks.request.mockImplementation(async (path: string) => answers[path.split("?")[0]!] ?? { files: [], nextCursor: null });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await list()).toBeTruthy();
  });
});

describe("the files", () => {
  const FILES = "/api/v1/workspace/projects/p1/files";
  const file = (id: string, name: string) => ({ id, name, sizeBytes: 5 * 1024 * 1024, uploadedByName: "Rohan", createdAt: "2026-08-01T10:00:00.000Z" });
  const project = (perm: object) => mocks.getProject.mockResolvedValue({ project: { id: "p1", _perm: perm } });
  const asked = () => mocks.request.mock.calls.map(([path]) => path as string).filter((path) => path.includes("/files"));
  const list = () => screen.findByRole("list", { name: "Files" });
  /** The comments are asked for beside the files, so they tell when the panel has settled. */
  const settled = async () => {
    await screen.findByText(/^No comments yet/);
    await waitFor(() => expect(mocks.getProject).toHaveBeenCalledWith("p1"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  it.each([
    ["to who has the project only through the task", () => project({ actions: ["view"] })],
    ["while it is not known, or could not be asked", () => mocks.getProject.mockRejectedValue(new ApiClientError(404, "NOT_FOUND", "raw"))],
  ])("are neither shown nor asked for %s", async (_name, given) => {
    given();
    show();
    await settled();
    expect(asked()).toEqual([]);
    expect(screen.queryByRole("heading", { name: "Files" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();
  });

  it("are those of this task, a page at a time, and each can be downloaded", async () => {
    project({ actions: ["view", "view_project_files"] });
    mocks.request.mockImplementation(async (path: string) => {
      if (path === `${FILES}/f1/download`) return { url: "https://storage.test/f1", fileName: "Brief.pdf" };
      if (path.startsWith(`${FILES}?`)) {
        return path.includes("cursor=next") ? { files: [file("f2", "Logo.svg")], nextCursor: null } : { files: [file("f1", "Brief.pdf")], nextCursor: "next" };
      }
      return { comments: [], nextCursor: null };
    });
    show();
    expect((await list()).textContent).toContain("Brief.pdf5.0 MB · Rohan");
    expect(new URLSearchParams(asked()[0]!.split("?")[1]).get("taskId")).toBe("t1");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(async () => expect(within(await list()).getAllByRole("listitem")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Download Brief.pdf" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith([{ url: "https://storage.test/f1", fileName: "Brief.pdf" }]));
    // Who sees them may not always add to them.
    expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();
  });

  it("say when one cannot be downloaded", async () => {
    project({ actions: ["view", "view_project_files"] });
    answers[FILES] = { files: [file("f1", "Brief.pdf")], nextCursor: null };
    show();
    const download = await screen.findByRole("button", { name: "Download Brief.pdf" });
    mocks.request.mockRejectedValue(new ApiClientError(503, "STORAGE_UNAVAILABLE", "raw words of the server"));
    fireEvent.click(download);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "Storage is unreachable. Try again.", tone: "urgent" }));
  });

  it("are added to the task through the tray, and to the raw files of its project", async () => {
    project({ actions: ["view", "view_project_files", "upload"] });
    show();
    expect(await screen.findByText("No files yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    const [options, picked] = mocks.pick.mock.calls[0]!;
    expect(options).toEqual({ multiple: true });
    const brief = new File(["x"], "Brief.pdf");
    picked([brief]);
    expect(mocks.add).toHaveBeenCalledTimes(1);
    const [[job]] = mocks.add.mock.calls[0]!;
    expect(job.file).toBe(brief);
    expect(await job.target()).toMatchObject({ intent: "project_file", projectId: "p1", taskId: "t1" });
  });

  it.each([
    ["the workspace is read-only", {}, { actions: ["view", "view_project_files"], denied: { upload: "read_only" } }, READ_ONLY],
    ["the task is closed", { systemCategory: "archived" }, { actions: ["view", "view_project_files", "upload"] }, "Reopen or restore the task to add files."],
  ])("are still listed when %s, and it says why none can be added", async (_name, extra, perm, reason) => {
    project(perm);
    answers[FILES] = { files: [file("f1", "Brief.pdf")], nextCursor: null };
    show(extra);
    await list();
    const add = screen.getByRole("button", { name: "Add files" });
    fireEvent.click(add);
    expect(mocks.pick).not.toHaveBeenCalled();
    fireEvent.focus(add);
    expect((await screen.findByRole("tooltip")).textContent).toContain(reason);
  });
});
