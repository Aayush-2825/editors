/** The board (K1b): a card moves by mouse and by keyboard, and only once the server has agreed. */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TasksPage } from "@/components/tasks/tasks-page";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: { getCurrentWorkspace: vi.fn(), getKanbanBoard: vi.fn(), listTasks: vi.fn(), listProjects: vi.fn(), listMembers: vi.fn() },
  /** The board's own requests, as they go out. */
  request: vi.fn(),
  /** Those for what was chosen of the page: apart, as they are no request about a card. */
  views: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  const apiRequest = async (path: string, ...rest: unknown[]) => {
    if (!path.includes("/view-preferences/")) return mocks.request(path, ...rest);
    mocks.views(path, ...rest);
    return { prefs: {} };
  };
  return { ...actual, apiRequest, api: { ...actual.api, ...mocks.api } };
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

const LANES = [
  ["todo", "To do", "backlog"],
  ["doing", "In progress", "in_progress"],
  ["grading", "Grading", "in_progress"],
] as const;
const STATUSES = LANES.map(([id, label, systemCategory]) => ({ id, label, color: "#888888", systemCategory, isDefault: id === "todo" }));
type LaneId = (typeof LANES)[number][0];

const task = (id: string, statusId: LaneId, extra = {}) => {
  const status = STATUSES.find((one) => one.id === statusId)!;
  return {
    id,
    title: `Task ${id}`,
    projectId: "p1",
    projectName: "Brand film",
    description: null,
    statusId,
    statusLabel: status.label,
    statusColor: status.color,
    systemCategory: status.systemCategory,
    assigneeId: null,
    assigneeName: null,
    priority: "medium",
    dueAt: null,
    rowVersion: 5,
    _perm: { actions: ["view", "update", "delete", "assign"] },
    ...extra,
  };
};
const board = (lanes: Partial<Record<LaneId, object[]>>) => ({
  statuses: STATUSES,
  columns: Object.fromEntries(
    LANES.map(([id]) => [id, { tasks: lanes[id] ?? [], totalCount: lanes[id]?.length ?? 0, hasMore: false, nextCursor: null }]),
  ),
});
const START = { todo: [task("a", "todo"), task("b", "todo"), task("c", "todo")], doing: [task("x", "doing"), task("y", "doing")] };

const WIDTH = 300;
const HEIGHT = 80;
/** Lanes side by side from the left, cards under one another from 100px: jsdom has no layout. */
function layOut() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const lane = this.closest("section");
    if (!lane) return new DOMRect(0, 0, 0, 0);
    const left = screen.getAllByRole("region").indexOf(lane) * WIDTH;
    const item = this.closest("li");
    const items = [...lane.querySelectorAll("li")];
    return new DOMRect(left, 100 + (item ? items.indexOf(item) : items.length) * HEIGHT, WIDTH - 20, HEIGHT);
  });
}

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
  vi.restoreAllMocks();
});
beforeEach(() => {
  for (const mock of [...Object.values(mocks.api), mocks.request, mocks.toast]) mock.mockReset();
  const { api } = mocks;
  api.getCurrentWorkspace.mockResolvedValue({ workspace: { name: "W" }, actor: {}, _perm: { actions: ["view_studio"] } });
  api.getKanbanBoard.mockResolvedValue(board(START));
  api.listTasks.mockResolvedValue({ tasks: [], hasMore: false, nextCursor: null });
  api.listProjects.mockResolvedValue({ projects: [{ id: "p1", name: "Brand film" }], nextCursor: null, _perm: { actions: [] } });
  mocks.request.mockResolvedValue({ task: {} });
  layOut();
});

const view = (search = "") =>
  renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} hasMemory>
      <TasksPage />
    </NuqsTestingAdapter>,
  );
const lane = (label: string) => screen.findByRole("region", { name: label });
/** The titles in a lane, from the top. */
const titles = async (label: string) =>
  within(await lane(label))
    .queryAllByRole("listitem")
    .map((item) => within(item).getAllByRole("button")[0]!.textContent!.match(/^Task [a-z]/)![0]);
const handle = (id: string) => screen.findByRole("button", { name: `Move Task ${id}` });
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
/**
 * dnd-kit stops every click on the page for 50 ms after a drag, the next test's included.
 * Its timer was set first, so it has run when this one does, on any machine.
 */
const released = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

async function press(...codes: string[]) {
  for (const code of codes) {
    fireEvent.keyDown(document.activeElement!, { code, key: code });
    // The sensor listens to the page from the next turn on.
    await settled();
  }
}
async function pickUp(id: string) {
  (await handle(id)).focus();
  await press("Space");
}
/** Holds a card by its title, and lets go of it at a point. */
async function dragTo(id: string, x: number, y: number) {
  const from = await screen.findByRole("button", { name: new RegExp(`^Task ${id}`) });
  fireEvent.mouseDown(from, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.mouseMove(document, { clientX: 30, clientY: 30 });
  await settled();
  fireEvent.mouseMove(document, { clientX: x, clientY: y });
  await settled();
  fireEvent.mouseUp(document, { clientX: x, clientY: y });
  await released();
}
/** The one request that was made: its address and its body. */
const sent = () => {
  expect(mocks.request).toHaveBeenCalledTimes(1);
  const [path, init] = mocks.request.mock.calls[0]!;
  expect(init.method).toBe("POST");
  return [path, JSON.parse(init.body)];
};
const TRANSITION = (id: string) => `/api/v1/workspace/tasks/${id}/transition`;
const REORDER = (id: string) => `/api/v1/workspace/tasks/${id}/reorder`;

describe("by keyboard", () => {
  it("goes to the lane beside, between the two cards it was put between", async () => {
    view();
    await pickUp("b");
    await press("ArrowRight", "Space");
    expect(sent()).toEqual([TRANSITION("b"), { toStatusId: "doing", expectedRowVersion: 5, afterId: "x", beforeId: "y" }]);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "Moved to In progress.", tone: "success" }));
  });

  it("goes up in its lane, which changes its place only", async () => {
    view();
    await pickUp("c");
    await press("ArrowUp", "ArrowUp", "Space");
    expect(sent()).toEqual([REORDER("c"), { afterId: null, beforeId: "a" }]);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "Moved within To do.", tone: "success" }));
  });

  it("goes to the end of its lane", async () => {
    view();
    await pickUp("a");
    await press("ArrowDown", "ArrowDown", "ArrowDown", "Space");
    expect(sent()).toEqual([REORDER("a"), { afterId: "c", beforeId: null }]);
  });

  it("names no card in a lane that shows none, which is its end", async () => {
    view();
    await pickUp("x");
    await press("ArrowRight", "Space");
    expect(sent()).toEqual([TRANSITION("x"), { toStatusId: "grading", expectedRowVersion: 5 }]);
  });

  it("asks for nothing when it is put back, or where it was", async () => {
    view();
    await pickUp("b");
    await press("ArrowRight", "Escape");
    await pickUp("b");
    await press("ArrowDown", "ArrowUp", "Space");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("says where the card is, by title and never by id", async () => {
    view();
    await pickUp("b");
    expect(screen.getByText("Holding Task b. To do, 2 of 3.")).toBeTruthy();
    await press("ArrowRight");
    expect(await screen.findByText("In progress, 2 of 3.")).toBeTruthy();
    await press("Escape");
    expect(await screen.findByText("Task b was put back.")).toBeTruthy();
  });

  it("keeps the focus on the card in its new lane", async () => {
    mocks.api.getKanbanBoard
      .mockResolvedValueOnce(board(START))
      .mockResolvedValue(board({ todo: [START.todo[0]!, START.todo[2]!], doing: [START.doing[0]!, task("b", "doing"), START.doing[1]!] }));
    view();
    await pickUp("b");
    await press("ArrowRight", "Space");
    await waitFor(async () => expect(await titles("In progress")).toEqual(["Task x", "Task b", "Task y"]));
    await waitFor(async () => expect(document.activeElement).toBe(await handle("b")));
  });
});

describe("by mouse", () => {
  it("lands above the card whose upper half it is let go on", async () => {
    view();
    await dragTo("a", WIDTH + 50, 100 + HEIGHT + 10);
    expect(sent()).toEqual([TRANSITION("a"), { toStatusId: "doing", expectedRowVersion: 5, afterId: "x", beforeId: "y" }]);
  });

  it("lands under the last card from its lower half on", async () => {
    view();
    await dragTo("a", WIDTH + 50, 100 + 2 * HEIGHT - 10);
    expect(sent()).toEqual([TRANSITION("a"), { toStatusId: "doing", expectedRowVersion: 5, afterId: "y", beforeId: null }]);
  });

  it("asks for nothing when it is let go beside the lanes", async () => {
    view();
    await dragTo("a", 5 * WIDTH, 120);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("still opens the card with a click", async () => {
    view();
    fireEvent.click(await screen.findByRole("button", { name: /^Task a/ }));
    expect(await screen.findByRole("complementary", { name: "Details" })).toBeTruthy();
  });
});

describe("by finger", () => {
  /** A touch, which goes to where it began for as long as it lasts. */
  const swipe = async (from: Element, x: number, y: number) => {
    const at = (clientX: number, clientY: number) => ({ touches: [{ clientX, clientY }], changedTouches: [{ clientX, clientY }] });
    fireEvent.touchStart(from, at(10, 10));
    fireEvent.touchMove(from, at(30, 30));
    await settled();
    fireEvent.touchMove(from, at(x, y));
    await settled();
    fireEvent.touchEnd(from, { ...at(x, y), touches: [] });
    await released();
  };

  it("takes the card by its handle to where it is let go", async () => {
    view();
    await swipe(await handle("a"), WIDTH + 50, 100 + HEIGHT + 10);
    expect(sent()).toEqual([TRANSITION("a"), { toStatusId: "doing", expectedRowVersion: 5, afterId: "x", beforeId: "y" }]);
  });

  it("leaves the rest of the card to scroll by", async () => {
    view();
    await swipe(await screen.findByRole("button", { name: /^Task a/ }), WIDTH + 50, 100 + HEIGHT + 10);
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("until the server has agreed", () => {
  it("shows the card where it was, and that it is moving", async () => {
    let agree!: (value: unknown) => void;
    mocks.request.mockReturnValue(new Promise((resolve) => (agree = resolve)));
    view();
    await pickUp("b");
    await press("ArrowRight", "Space");
    expect(await titles("To do")).toEqual(["Task a", "Task b", "Task c"]);
    expect(await titles("In progress")).toEqual(["Task x", "Task y"]);
    expect((await handle("b")).getAttribute("aria-busy")).toBe("true");
    expect(mocks.toast).not.toHaveBeenCalled();

    // Its neighbours are not known until the lane is read again, so no other card moves meanwhile.
    await pickUp("a");
    await press("ArrowDown", "Space");
    expect(mocks.request).toHaveBeenCalledTimes(1);

    mocks.api.getKanbanBoard.mockResolvedValue(board({ ...START, todo: [START.todo[0]!, START.todo[2]!], doing: [task("b", "doing")] }));
    agree({ task: {} });
    await waitFor(async () => expect(await titles("In progress")).toEqual(["Task b"]));
    expect((await handle("b")).getAttribute("aria-busy")).toBeNull();
  });
});

describe("when the server refuses", () => {
  it.each([
    ["STALE_RESOURCE", "This task changed. The board has been refreshed."],
    ["NEIGHBOUR_MOVED", "Someone else moved a card here. Showing the latest order."],
    ["SYSTEM_TRANSITION", "A task goes back to this column by itself, when its review is cancelled or a new version is uploaded."],
    ["INVALID_TRANSITION", "This task cannot go to that column."],
    ["TASK_NOT_FOUND", "This task is no longer available."],
    ["STATUS_NOT_FOUND", "That column is no longer there."],
    ["SOMETHING_NEW", "Could not move the task. Try again."],
  ])("%s is said in our words, over the order as it is now", async (code, message) => {
    mocks.request.mockRejectedValue(new ApiClientError(409, code, "raw words of the server"));
    mocks.api.getKanbanBoard
      .mockResolvedValueOnce(board(START))
      .mockResolvedValue(board({ ...START, doing: [START.doing[1]!, START.doing[0]!] }));
    view();
    await pickUp("b");
    await press("ArrowRight", "Space");
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message, tone: "urgent" }));
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(await titles("To do")).toEqual(["Task a", "Task b", "Task c"]);
    expect(await titles("In progress")).toEqual(["Task y", "Task x"]);
  });

  it("does not blame a role for a lost connection", async () => {
    mocks.request.mockRejectedValue(new TypeError("Failed to fetch"));
    view();
    await pickUp("b");
    await press("ArrowRight", "Space");
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "Could not move the task. Try again.", tone: "urgent" }));
  });

  it.each([
    ["agreed to", () => mocks.request.mockResolvedValue({ task: {} })],
    ["refused", () => mocks.request.mockRejectedValue(new ApiClientError(409, "NEIGHBOUR_MOVED", "raw"))],
  ])("does not claim to show the latest after a move that was %s when it could not be read", async (_name, answer) => {
    answer();
    mocks.api.getKanbanBoard.mockResolvedValueOnce(board(START)).mockRejectedValue(new TypeError("Failed to fetch"));
    view();
    await pickUp("b");
    await press("ArrowRight", "Space");
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        message: "The board could not be read again. Reload the page to see where the card is.",
        tone: "urgent",
      }),
    );
    expect(mocks.toast).toHaveBeenCalledTimes(1);
  });
});

describe("a card that cannot be moved", () => {
  it("has no handle for someone who may not change it, and does not follow the mouse", async () => {
    mocks.api.getKanbanBoard.mockResolvedValue(board({ ...START, todo: [task("a", "todo", { _perm: { actions: ["view"] } })] }));
    view();
    await dragTo("a", WIDTH + 50, 110);
    expect(screen.queryByRole("button", { name: "Move Task a" })).toBeNull();
    expect(await handle("x")).toBeTruthy();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("says why in a workspace that is read-only", async () => {
    mocks.api.getKanbanBoard.mockResolvedValue(
      board({ todo: [task("a", "todo", { _perm: { actions: ["view"], denied: { update: "read_only" } } })] }),
    );
    view();
    const grip = await handle("a");
    expect(grip.getAttribute("aria-disabled")).toBe("true");
    await pickUp("a");
    await press("ArrowRight", "Space");
    await dragTo("a", WIDTH + 50, 110);
    expect(mocks.request).not.toHaveBeenCalled();
    fireEvent.focus(grip);
    expect((await screen.findByRole("tooltip")).textContent).toContain("This workspace is read-only.");
  });
});

describe("a lane longer than a page", () => {
  const LANE = "/api/v1/workspace/tasks/kanban/columns/todo?";
  const long = (tasks: object[]) => {
    const all = board({ ...START, todo: tasks });
    Object.assign(all.columns.todo!, { totalCount: 5, hasMore: true, nextCursor: "after-c" });
    return all;
  };
  const rest = { tasks: [task("d", "todo"), task("e", "todo")], totalCount: 5, hasMore: false, nextCursor: null };

  it("reads on from where the board stopped, with the board's filters, and once only", async () => {
    mocks.api.getKanbanBoard.mockResolvedValue(long(START.todo));
    mocks.request.mockResolvedValue(rest);
    view("?project=p1&priority=high");
    const more = await screen.findByRole("button", { name: "Load more in To do" });
    fireEvent.click(more);
    fireEvent.click(more);
    await waitFor(async () => expect(await titles("To do")).toEqual(["Task a", "Task b", "Task c", "Task d", "Task e"]));
    expect(mocks.request).toHaveBeenCalledTimes(1);
    const [path] = mocks.request.mock.calls[0]!;
    expect(path.startsWith(LANE)).toBe(true);
    expect(Object.fromEntries(new URLSearchParams(path.slice(LANE.length)))).toEqual({ projectId: "p1", priority: "high", cursor: "after-c" });
    expect(screen.queryByRole("button", { name: "Load more in To do" })).toBeNull();
    expect(mocks.api.getKanbanBoard).toHaveBeenCalledTimes(1);
  });

  it("is still as long after a move, read again from the new order", async () => {
    mocks.api.getKanbanBoard.mockResolvedValue(long(START.todo));
    mocks.request.mockImplementation(async (path: string) => (path.startsWith(LANE) ? rest : { task: {} }));
    view();
    fireEvent.click(await screen.findByRole("button", { name: "Load more in To do" }));
    await pickUp("e");
    await press("ArrowUp", "Space");
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "Moved within To do.", tone: "success" }));
    expect(mocks.request.mock.calls.map(([path]) => path.split("?")[0])).toEqual([LANE.slice(0, -1), REORDER("e"), LANE.slice(0, -1)]);
    expect(await titles("To do")).toHaveLength(5);
  });

  describe("asked for its next page while the board is read again after a move", () => {
    const FIVE = ["Task a", "Task b", "Task c", "Task d", "Task e"];
    /** Moves a card, and asks for the page while the new order is on its way. */
    const during = async (page: () => Promise<unknown>) => {
      let show!: () => void;
      const again = long(START.todo);
      again.columns.todo!.nextCursor = "after-c-now" as never;
      mocks.api.getKanbanBoard.mockResolvedValueOnce(long(START.todo)).mockReturnValue(new Promise((resolve) => (show = () => resolve(again))));
      mocks.request.mockImplementation(async (path: string) => {
        if (!path.startsWith(LANE)) return { task: {} };
        return path.includes("after-c-now") ? rest : page();
      });
      view();
      await pickUp("c");
      await press("ArrowUp", "Space");
      await waitFor(() => expect(mocks.api.getKanbanBoard).toHaveBeenCalledTimes(2));
      fireEvent.click(await screen.findByRole("button", { name: "Load more in To do" }));
      return { show };
    };
    const over = () => waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "Moved within To do.", tone: "success" }));

    it("keeps the page that came first", async () => {
      const { show } = await during(async () => rest);
      await waitFor(async () => expect(await titles("To do")).toEqual(FIVE));
      show();
      await over();
      await settled();
      expect(await titles("To do")).toEqual(FIVE);
    });

    it("has the page that comes last, too", async () => {
      let send!: () => void;
      const { show } = await during(() => new Promise((resolve) => (send = () => resolve(rest))));
      show();
      await over();
      send();
      await settled();
      expect(await titles("To do")).toEqual(FIVE);
      expect(mocks.toast).toHaveBeenCalledTimes(1);
    });

    it("does not complain of a page that the new order has brought", async () => {
      let fail!: () => void;
      const { show } = await during(() => new Promise((_, reject) => (fail = () => reject(new ApiClientError(400, "INVALID_CURSOR", "raw")))));
      show();
      await over();
      fail();
      await settled();
      expect(await titles("To do")).toEqual(FIVE);
      expect(mocks.toast).toHaveBeenCalledTimes(1);
    });
  });

  describe("with a card put at the end of what is shown", () => {
    /** The server's side of it: a lane in its order, read two cards at a time. */
    const serve = (todo: string[], doing: string[]) => {
      const order = { todo: [...todo], doing: [...doing] };
      const page = (id: "todo" | "doing", from: number) => ({
        tasks: order[id].slice(from, from + 2).map((one) => task(one, id)),
        totalCount: order[id].length,
        hasMore: order[id].length > from + 2,
        nextCursor: order[id].length > from + 2 ? String(from + 2) : null,
      });
      mocks.api.getKanbanBoard.mockImplementation(async () => {
        const all = board({});
        Object.assign(all.columns, { todo: page("todo", 0), doing: page("doing", 0) });
        return all;
      });
      mocks.request.mockImplementation(async (path: string, init?: { body: string }) => {
        const read = path.match(/columns\/(todo|doing)\?.*cursor=(\d+)/);
        if (read) return page(read[1] as "todo" | "doing", Number(read[2]));
        const id = path.match(/tasks\/(\w+)\//)![1]!;
        const { toStatusId, afterId } = JSON.parse(init!.body);
        const to = (toStatusId ?? (order.todo.includes(id) ? "todo" : "doing")) as "todo" | "doing";
        for (const lane of [order.todo, order.doing]) if (lane.includes(id)) lane.splice(lane.indexOf(id), 1);
        order[to].splice(order[to].indexOf(afterId) + 1, 0, id);
        return { task: {} };
      });
    };

    it("still shows it when it came from another lane, and no more of the lane than that takes", async () => {
      serve(["a"], ["u", "v", "w", "x", "y", "z"]);
      view();
      await pickUp("a");
      await press("ArrowRight", "ArrowDown", "ArrowDown", "Space");
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "Moved to In progress.", tone: "success" }));
      expect(await titles("In progress")).toEqual(["Task u", "Task v", "Task a", "Task w"]);
      expect(screen.getByRole("button", { name: "Load more in In progress" })).toBeTruthy();
      await waitFor(async () => expect(document.activeElement).toBe(await handle("a")));
    });

    it("still shows it when it was in the lane, which is no longer for it", async () => {
      serve(["a"], ["u", "v", "w", "x"]);
      view();
      await pickUp("u");
      await press("ArrowDown", "ArrowDown", "Space");
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "Moved within In progress.", tone: "success" }));
      expect(await titles("In progress")).toEqual(["Task v", "Task u"]);
    });

    it("reads no further when the server refuses", async () => {
      serve(["a"], ["u", "v", "w"]);
      const answer = mocks.request.getMockImplementation()!;
      mocks.request.mockImplementation(async (path: string, init?: object) => {
        if (path.endsWith("/transition")) throw new ApiClientError(409, "NEIGHBOUR_MOVED", "raw");
        return answer(path, init);
      });
      view();
      await pickUp("a");
      await press("ArrowRight", "ArrowDown", "ArrowDown", "Space");
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
      expect(await titles("In progress")).toEqual(["Task u", "Task v"]);
    });
  });

  it("says when it cannot be read, and keeps what is there", async () => {
    mocks.api.getKanbanBoard.mockResolvedValue(long(START.todo));
    mocks.request.mockRejectedValue(new ApiClientError(400, "INVALID_CURSOR", "raw"));
    view();
    fireEvent.click(await screen.findByRole("button", { name: "Load more in To do" }));
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({ message: "This list changed. Reload and try again.", tone: "urgent" }),
    );
    expect(await titles("To do")).toEqual(["Task a", "Task b", "Task c"]);
  });
});

describe("a lane that cannot take the card", () => {
  const FLOW = [
    ["doing", "In progress", "in_progress"],
    ["review", "In review", "in_review"],
    ["approved", "Approved", "approved"],
    ["delivered", "Delivered", "delivered"],
    ["archived", "Archived", "archived"],
  ] as const;
  const flow = (statusId: string, perm: object) => {
    const statuses = FLOW.map(([id, label, systemCategory]) => ({ id, label, color: "#888888", systemCategory, isDefault: false }));
    const { id, label, systemCategory } = statuses.find((one) => one.id === statusId)!;
    const held = { ...task("a", "todo"), statusId: id, statusLabel: label, systemCategory, _perm: perm };
    const columns = statuses.map((one) => {
      const tasks = one.id === statusId ? [held] : [];
      return [one.id, { tasks, totalCount: tasks.length, hasMore: false, nextCursor: null }];
    });
    return { statuses, columns: Object.fromEntries(columns) };
  };
  const EDITOR = { actions: ["view", "update"] };
  const MANAGER = { actions: ["view", "update", "delete", "assign", "archive"], denied: { deliver: "state", reopen: "state" } };
  const REVIEW = "Set by the review flow.";
  /** What each lane says while a card is held. */
  const reasons = async () =>
    Promise.all(FLOW.map(async ([, label]) => within(await lane(label)).queryByTestId("lane-refusal")?.textContent ?? null));

  it.each([
    ["an editor", EDITOR, [null, REVIEW, REVIEW, "Only a manager can deliver a task.", "Only a manager can archive a task."]],
    ["a manager", MANAGER, [null, REVIEW, REVIEW, "Only an approved task can be delivered.", null]],
  ])("says why to %s, from what the server lists for the card, and only while one is held", async (_name, perm, expected) => {
    mocks.api.getKanbanBoard.mockResolvedValue(flow("doing", perm));
    view();
    await handle("a");
    expect(await reasons()).toEqual([null, null, null, null, null]);
    await pickUp("a");
    expect(await reasons()).toEqual(expected);
    await press("Escape");
    expect(await reasons()).toEqual([null, null, null, null, null]);
  });

  it("says so of a way back that nobody can take, whatever the server lists for the card", async () => {
    mocks.api.getKanbanBoard.mockResolvedValue(flow("approved", { actions: ["view", "update", "deliver", "archive"] }));
    view();
    await pickUp("a");
    expect(await reasons()).toEqual(["Goes back here by itself with a new version.", REVIEW, null, null, null]);
    await press("ArrowLeft", "ArrowLeft", "Space");
    expect(mocks.toast).toHaveBeenCalledWith({
      message: "A task goes back to this column by itself, when its review is cancelled or a new version is uploaded.",
      tone: "urgent",
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("refuses the drop with the whole sentence and asks the server for nothing", async () => {
    mocks.api.getKanbanBoard.mockResolvedValue(flow("doing", MANAGER));
    view();
    await pickUp("a");
    await press("ArrowRight");
    expect(await screen.findByText(`In review, 1 of 1. ${REVIEW}`)).toBeTruthy();
    await press("Space");
    expect(mocks.toast).toHaveBeenCalledWith({
      message: "This column is set by the review flow. Request a review on the deliverable instead.",
      tone: "urgent",
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("lets an approved card be delivered by who the server says may", async () => {
    mocks.api.getKanbanBoard.mockResolvedValue(flow("approved", { actions: ["view", "update", "deliver", "archive"] }));
    view();
    await pickUp("a");
    await press("ArrowRight", "Space");
    expect(sent()).toEqual([TRANSITION("a"), { toStatusId: "delivered", expectedRowVersion: 5 }]);
  });

  describe("from delivered", () => {
    const REOPENER = { actions: ["view", "update", "reopen", "archive"] };
    const reopen = async () => {
      mocks.api.getKanbanBoard.mockResolvedValue(flow("delivered", REOPENER));
      view();
      await pickUp("a");
      await press("ArrowLeft", "ArrowLeft", "ArrowLeft", "Space");
      return screen.findByRole("dialog", { name: "Reopen Task a" });
    };

    it("asks why it is reopened, and sends that", async () => {
      const dialog = await reopen();
      expect(mocks.request).not.toHaveBeenCalled();
      const send = within(dialog).getByRole("button", { name: "Reopen task" });
      fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "   " } });
      fireEvent.click(send);
      expect(mocks.request).not.toHaveBeenCalled();
      fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: " New logo " } });
      fireEvent.click(send);
      await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
      expect(sent()).toEqual([TRANSITION("a"), { toStatusId: "doing", expectedRowVersion: 5, reason: "New logo" }]);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    const MOVING = "Moving Task a to In progress.";
    const CHANGED = "This task changed. The board has been refreshed.";
    /** The board with the card as somebody else has left it. */
    const now = (statusId: string, perm: object = REOPENER, doing: object[] = []) => {
      const all = flow(statusId, perm);
      Object.assign(all.columns[statusId]!.tasks[0]!, { rowVersion: 6 });
      all.columns.doing!.tasks.unshift(...(doing as never[]));
      return all;
    };
    const say = (dialog: HTMLElement, reason: string) => {
      fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: reason } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Reopen task" }));
    };
    /** The server's answer, when it is time for it. */
    const waiting = () => {
      const answer = {} as { agree: (value: unknown) => void; refuse: (error: Error) => void };
      mocks.request.mockReturnValueOnce(new Promise((agree, refuse) => Object.assign(answer, { agree, refuse })));
      return answer;
    };
    const stale = () => new ApiClientError(409, "STALE_RESOURCE", "raw");

    it("says that it is moving once it is asked for, not when the question is", async () => {
      const answer = waiting();
      const dialog = await reopen();
      expect(screen.queryByText(MOVING)).toBeNull();
      say(dialog, "New logo");
      expect((await within(dialog).findByText(MOVING)).getAttribute("role")).toBe("status");
      answer.agree({ task: {} });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.queryByText(MOVING)).toBeNull();
    });

    it("keeps the reason until the server has agreed, and asks again for the card as it is now", async () => {
      const answer = waiting();
      const dialog = await reopen();
      const behind = vi.fn();
      screen.getByRole("button", { name: "Move Task a", hidden: true }).addEventListener("focus", behind);
      say(dialog, "New logo");
      // A tap on the words of the dialog leaves the focus nowhere.
      (document.activeElement as HTMLElement).blur();
      await settled();
      expect(screen.getByRole("dialog")).toBe(dialog);
      mocks.api.getKanbanBoard.mockResolvedValue(now("delivered", REOPENER, [task("x", "doing")]));
      answer.refuse(stale());
      expect((await within(dialog).findByRole("alert")).textContent).toBe(CHANGED);
      expect(within(dialog).getByLabelText<HTMLTextAreaElement>("Reason").value).toBe("New logo");
      // Said once, where the person is; the board behind does not take them away.
      expect(mocks.toast).not.toHaveBeenCalled();
      expect(behind).not.toHaveBeenCalled();

      fireEvent.click(within(dialog).getByRole("button", { name: "Reopen task" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const again = JSON.parse(mocks.request.mock.calls[1]![1].body);
      expect(again).toEqual({ toStatusId: "doing", expectedRowVersion: 6, reason: "New logo", afterId: "x", beforeId: null });
      expect(mocks.toast.mock.calls).toEqual([[{ message: "Moved to In progress.", tone: "success" }]]);
    });

    it("says so when somebody else has reopened it, and does not ask for it again", async () => {
      const answer = waiting();
      const dialog = await reopen();
      say(dialog, "New logo");
      mocks.api.getKanbanBoard.mockResolvedValue(now("doing"));
      answer.refuse(stale());
      await within(dialog).findByText(CHANGED);
      fireEvent.click(within(dialog).getByRole("button", { name: "Reopen task" }));
      expect(await within(dialog).findByText("This task is no longer delivered.")).toBeTruthy();
      expect(mocks.request).toHaveBeenCalledTimes(1);
    });

    it("still says what went wrong to who has closed the dialog", async () => {
      const answer = waiting();
      const dialog = await reopen();
      say(dialog, "New logo");
      await settled();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      answer.refuse(stale());
      await waitFor(() => expect(mocks.toast.mock.calls).toEqual([[{ message: CHANGED, tone: "urgent" }]]));
      await settled();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("takes the focus to the card in its new lane", async () => {
      const dialog = await reopen();
      mocks.api.getKanbanBoard.mockResolvedValue(now("doing"));
      say(dialog, "New logo");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(await titles("In progress")).toEqual(["Task a"]);
      await waitFor(async () => expect(document.activeElement).toBe(await handle("a")));
    });

    it("leaves it delivered when nobody says why", async () => {
      const dialog = await reopen();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(mocks.request).not.toHaveBeenCalled();
    });

    it("is not offered to who may not reopen", async () => {
      mocks.api.getKanbanBoard.mockResolvedValue(flow("delivered", EDITOR));
      view();
      await pickUp("a");
      expect((await reasons())[0]).toBe("Only a manager can reopen a task.");
    });
  });
});

describe("what a card says of its videos", () => {
  const latest = { versionNumber: 3, posterUrl: null, reviewStatus: "changes_requested", isClientVisible: true };
  const show = async (deliverables?: object) => {
    mocks.api.getKanbanBoard.mockResolvedValue(board({ todo: [task("a", "todo", deliverables ? { deliverables } : {})] }));
    view();
    return (await screen.findByRole("button", { name: /^Task a/ })).textContent;
  };

  it("has the newest version, its review, and in words that the client sees it", async () => {
    expect(await show({ count: 2, latest })).toMatch(/2 videosv3Changes requestedClient can see$/);
  });
  it("does not say so of a version that the client does not see", async () => {
    expect(await show({ count: 1, latest: { ...latest, reviewStatus: "draft", isClientVisible: false } })).toMatch(/1 videov3Draft$/);
  });
  it("says nothing of a task without videos, or with none that this person sees", async () => {
    expect(await show({ count: 0, latest: null })).toMatch(/Medium$/);
  });
});

describe("who is shown what", () => {
  it("asks for nothing on behalf of a client, and shows them nothing", async () => {
    mocks.api.getCurrentWorkspace.mockResolvedValue({ workspace: { name: "W" }, actor: {}, _perm: { actions: ["view"] } });
    const { container } = view("?project=p1");
    await waitFor(() => expect(mocks.api.getCurrentWorkspace).toHaveBeenCalled());
    await settled();
    expect(container.textContent).toBe("");
    for (const call of ["getKanbanBoard", "listTasks", "listProjects", "listMembers"] as const) expect(mocks.api[call]).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.views).not.toHaveBeenCalled();
  });

  it("asks for no names of the team for an editor with one task, and offers only to move and open it", async () => {
    mocks.api.getKanbanBoard.mockResolvedValue(board({ todo: [task("a", "todo", { _perm: { actions: ["view", "update"] } })] }));
    view();
    await handle("a");
    expect(mocks.views.mock.calls).toEqual([["/api/v1/workspace/me/view-preferences/tasks"]]);
    expect(mocks.api.listMembers).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox", { name: "Assignee" })).toBeNull();
    const buttons = screen.getAllByRole("region").flatMap((one) => within(one).queryAllByRole("button"));
    expect(buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent!.slice(0, 6))).toEqual(["Task a", "Move Task a"]);
    await pickUp("a");
    await press("ArrowRight", "Space");
    expect(sent()).toEqual([TRANSITION("a"), { toStatusId: "doing", expectedRowVersion: 5 }]);
  });
});
