/** The team's canvas of a project (CANVAS-MODE-PLAN §4, §11, §12). */
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { stubBoardDom } from "@/components/canvas/__tests__/board-dom";
import { freeSpot } from "@/components/project-canvas/cards";
import ProjectCanvas from "@/components/project-canvas/project-canvas";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  canvas: {
    get: vi.fn(), addItems: vi.fn(), updateItems: vi.fn(), removeItems: vi.fn(), addEdge: vi.fn(), removeEdge: vi.fn(),
    notes: vi.fn(), addNote: vi.fn(), preview: vi.fn(), publish: vi.fn(), withdraw: vi.fn(), createShareLink: vi.fn(),
  },
  resolve: vi.fn(),
  listTasks: vi.fn(),
  push: vi.fn(),
  socket: null as unknown,
}));
vi.mock("@/components/chat/chat-realtime-provider", () => ({ useChatRealtime: () => ({ socket: mocks.socket }) }));
vi.mock("@/lib/canvas-api", () => ({ canvasApi: mocks.canvas }));
vi.mock("@/lib/api-client", async (original) => {
  const real = await original<typeof import("@/lib/api-client")>();
  return { ...real, api: { ...real.api, resolveReferences: mocks.resolve, listTasks: mocks.listTasks } };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.push }) }));

const task = (over: Record<string, unknown> = {}) => ({ id: "i1", kind: "task", x: 0, y: 0, width: 240, height: 128, stackKey: "a", ref: { id: "t1" }, tone: "neutral", rowVersion: 1, ...over });
const note = { id: "i2", kind: "note", x: 320, y: 0, width: 240, height: 128, stackKey: "b", ref: null, noteText: "Keep the pause", tone: "neutral", rowVersion: 1 };
const board = (items: unknown[], actions = ["view", "update", "publish_version", "comment_internal"]) => ({
  canvas: { id: "c", rowVersion: 1, publication: null }, items, edges: [], _perm: { actions },
});
const taskView = { available: true, kind: "task", view: { id: "t1", projectId: "p", title: "Grade reel 2", status: { label: "In progress", color: "x" }, assignee: null, dueAt: null } };

type Ack = (error: Error | null, result?: { ok: boolean; code?: string }) => void;
/** The shared socket, as far as the canvas uses it. `answers` are given to the joins in turn. */
function fakeSocket(answers: { ok: boolean; code?: string }[] = []) {
  const listeners = new Map<string, Set<(payload?: unknown) => void>>();
  const sent: [string, unknown][] = [];
  const emit = (event: string, payload: unknown, ack?: Ack) => {
    sent.push([event, payload]);
    ack?.(null, answers.shift() ?? { ok: true });
  };
  return {
    connected: true,
    sent,
    joins: () => sent.filter(([event]) => event === "canvas:join"),
    emit,
    timeout: () => ({ emit }),
    on: (event: string, listener: (payload?: unknown) => void) => void listeners.set(event, (listeners.get(event) ?? new Set()).add(listener)),
    off: (event: string, listener: (payload?: unknown) => void) => void listeners.get(event)?.delete(listener),
    receive: (event: string, payload?: unknown) => act(() => listeners.get(event)?.forEach((listener) => listener(payload))),
  };
}

beforeAll(() => import("@/components/canvas/canvas-board"));
beforeEach(() => {
  vi.resetAllMocks();
  mocks.socket = null;
  stubBoardDom({ width: 1440 });
  mocks.canvas.get.mockResolvedValue(board([task(), note]));
  mocks.resolve.mockImplementation(async (refs: unknown[]) => ({ items: refs.map(() => taskView) }));
  mocks.canvas.notes.mockResolvedValue({ comments: [], nextCursor: null });
  mocks.listTasks.mockResolvedValue({ tasks: [{ id: "t9", title: "Cut the teaser" }], nextCursor: null });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const setUp = () => renderWithTooltips(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ProjectCanvas projectId="p" />
  </QueryClientProvider>,
);
const item = (title: string) => screen.findByRole("group", { name: new RegExp(`: ${title}`) });
const press = (key: string, extra = {}) => fireEvent.keyDown(document.activeElement!, { key, ...extra });

describe("what the canvas shows", () => {
  it("asks the resolver for what the cards point at, and nothing of a note", async () => {
    setUp();
    expect(await item("Grade reel 2")).toBeTruthy();
    expect(await item("Keep the pause")).toBeTruthy();
    expect(mocks.resolve.mock.calls[0]![0]).toEqual([{ kind: "task", id: "t1" }]);
  });

  it("says only Not available of a card the reader may not see", async () => {
    mocks.canvas.get.mockResolvedValue(board([task()]));
    mocks.resolve.mockResolvedValue({ items: [{ available: false }] });
    setUp();
    const card = await screen.findByRole("group", { name: "Not available" });
    expect(card.textContent).toBe("Not available");
    expect(document.body.textContent).not.toContain("t1");
  });

  it("says that an empty canvas is empty, and offers to add", async () => {
    mocks.canvas.get.mockResolvedValue({ canvas: null, items: [], edges: [], _perm: { actions: ["view", "update"] } });
    setUp();
    expect(await screen.findByText("Nothing on the canvas yet.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Add from project" }).length).toBeGreaterThan(0);
  });

  it("offers no change to someone who may only look", async () => {
    mocks.canvas.get.mockResolvedValue(board([task()], ["view"]));
    setUp();
    await item("Grade reel 2");
    for (const name of ["Add from project", "Add note", "Remove", "Arrow", "Client preview"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });
});

describe("changing the canvas", () => {
  it("adds what is picked from the project, as ids only", async () => {
    mocks.canvas.addItems.mockResolvedValue({ items: [task({ id: "i9", ref: { id: "t9" } })] });
    setUp();
    await item("Grade reel 2");
    fireEvent.click(screen.getByRole("button", { name: "Add from project" }));
    fireEvent.click(await screen.findByRole("button", { name: "Tasks" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add Cut the teaser" }));
    await waitFor(() => expect(mocks.canvas.addItems).toHaveBeenCalled());
    const [, [added]] = mocks.canvas.addItems.mock.calls[0]!;
    expect(added).toEqual({ kind: "task", ref: { id: "t9" }, x: expect.any(Number), y: expect.any(Number), width: 240, height: 128 });
  });

  it("says a move was overtaken and shows where the card is now", async () => {
    mocks.canvas.updateItems.mockResolvedValue({ items: [{ id: "i1", status: "stale", item: task({ x: 640, rowVersion: 5 }) }] });
    setUp();
    (await item("Grade reel 2")).focus();
    press("ArrowDown", { shiftKey: true });
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(expect.objectContaining({ message: "Someone moved this. Showing where it is now." })));
    expect(mocks.canvas.updateItems.mock.calls[0]![1]).toEqual([{ id: "i1", expectedRowVersion: 1, x: 0, y: 16 }]);
    await waitFor(async () => expect((await item("Grade reel 2")).style.transform).toContain("640px"));
  });

  it("removes a card and puts it back with Undo", async () => {
    mocks.canvas.removeItems.mockResolvedValue({ removed: ["i1"] });
    mocks.canvas.addItems.mockResolvedValue({ items: [task({ id: "i3" })] });
    setUp();
    (await item("Grade reel 2")).focus();
    press("Delete");
    await waitFor(() => expect(mocks.canvas.removeItems).toHaveBeenCalledWith("p", ["i1"]));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(mocks.canvas.addItems).toHaveBeenCalled());
    expect(mocks.canvas.addItems.mock.calls[0]![1]).toEqual([{ kind: "task", ref: { id: "t1" }, x: 0, y: 0, width: 240, height: 128, tone: "neutral" }]);
  });

  it("keeps Undo and the client preview when the last card is gone", async () => {
    mocks.canvas.get.mockResolvedValue(board([task()]));
    mocks.canvas.removeItems.mockResolvedValue({ removed: ["i1"] });
    setUp();
    (await item("Grade reel 2")).focus();
    press("Delete");
    expect(await screen.findByText("Nothing on the canvas yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Client preview" })).toBeTruthy();
  });

  it("stops adding at 2,000 cards and says why", async () => {
    mocks.canvas.get.mockResolvedValue(board(Array.from({ length: 2000 }, (_, i) => ({ ...note, id: `n${i}`, x: (i % 50) * 320, y: Math.floor(i / 50) * 200 }))));
    setUp();
    expect(await screen.findByText(/holds 2,000 cards, which is the most/)).toBeTruthy();
    const add = screen.getByRole("button", { name: "Add note" });
    fireEvent.click(add);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.canvas.addItems).not.toHaveBeenCalled();
  });

  it("keeps a note's typed text when someone else changed it", async () => {
    mocks.canvas.updateItems.mockResolvedValue({ items: [{ id: "i2", status: "stale", item: { ...note, noteText: "Theirs", rowVersion: 4 } }] });
    setUp();
    (await item("Keep the pause")).focus();
    press("Enter");
    const box = await screen.findByRole("textbox", { name: "Note text" });
    fireEvent.change(box, { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(await screen.findByText("Someone changed this note. Your text is kept; save again to put it over theirs.")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Note text" }) as HTMLTextAreaElement).value).toBe("Mine");
  });

  it("shows the cap's own words when the server refuses", async () => {
    mocks.canvas.addItems.mockRejectedValue(new ApiClientError(422, "CANVAS_LIMIT", "raw server text"));
    setUp();
    await item("Grade reel 2");
    fireEvent.click(screen.getByRole("button", { name: "Add from project" }));
    fireEvent.click(await screen.findByRole("button", { name: "Tasks" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add Cut the teaser" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.push.mock.calls[0]![0].message).not.toContain("raw server text");
  });

  it("previews for the client with what stays behind, and publishes", async () => {
    mocks.canvas.preview.mockResolvedValue({ items: [{ ordinal: 0, kind: "deliverable", x: 0, y: 0, width: 240, height: 184, view: { deliverableId: "d", versionId: "v", name: "Launch film", versionNumber: 2, posterUrl: null } }], edges: [], hidden: 3 });
    mocks.canvas.publish.mockResolvedValue({ publication: { id: "pub", number: 1 } });
    setUp();
    await item("Grade reel 2");
    fireEvent.click(screen.getByRole("button", { name: "Client preview" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("3 items stay with the team")).toBeTruthy();
    expect(within(dialog).getByText(/Notes, tasks, raw files, people/)).toBeTruthy();
    expect(within(dialog).getByText("Launch film · version 2")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(mocks.canvas.publish).toHaveBeenCalledWith("p", false, expect.any(String)));
  });
});

describe("the live room", () => {
  const changed = (more: Record<string, unknown> = {}) => ({ projectId: "p", canvasId: "c", itemIds: [], removedIds: [], ...more });
  const live = (answers?: { ok: boolean; code?: string }[]) => {
    const socket = fakeSocket(answers);
    mocks.socket = socket;
    return socket;
  };

  it("joins the project's room, names who is there, and leaves with the view", async () => {
    const socket = live();
    const view = setUp();
    await item("Grade reel 2");
    expect(socket.joins()).toEqual([["canvas:join", "p"]]);
    socket.receive("canvas:presence", { projectId: "other", people: [{ userId: "x", name: "Nobody here" }] });
    socket.receive("canvas:presence", { projectId: "p", people: [{ userId: "u1", name: "Priya" }, { userId: "u2", name: "Dana" }] });
    expect(screen.getByText("On this canvas: Priya, Dana")).toBeTruthy();
    expect(screen.queryByText(/Nobody here/)).toBeNull();
    view.unmount();
    expect(socket.sent.at(-1)).toEqual(["canvas:leave", "p"]);
  });

  it("takes a removed card away at once and reads the board again for the rest", async () => {
    const socket = live();
    setUp();
    await item("Keep the pause");
    mocks.canvas.get.mockClear();
    mocks.canvas.get.mockResolvedValue(board([task({ x: 640, rowVersion: 2 })]));
    socket.receive("canvas:changed", changed({ projectId: "other", removedIds: ["i1"] }));
    expect(mocks.canvas.get).not.toHaveBeenCalled();
    socket.receive("canvas:changed", changed({ itemIds: ["i1"], removedIds: ["i2"] }));
    await waitFor(() => expect(screen.queryByRole("group", { name: /Keep the pause/ })).toBeNull());
    await waitFor(async () => expect((await item("Grade reel 2")).style.transform).toContain("640px"));
  });

  it("asks to join again when the server could not tell, and not when it refused", async () => {
    const socket = live([{ ok: false, code: "SERVER_ERROR" }, { ok: true }]);
    setUp();
    await item("Grade reel 2");
    await waitFor(() => expect(socket.joins()).toHaveLength(2), { timeout: 3000 });
    cleanup();
    const refused = live([{ ok: false, code: "FORBIDDEN" }]);
    setUp();
    await item("Grade reel 2");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(refused.joins()).toHaveLength(1);
  });

  it("joins again after a lost connection", async () => {
    const socket = live();
    setUp();
    await item("Grade reel 2");
    socket.receive("disconnect");
    socket.receive("connect");
    expect(socket.joins()).toHaveLength(2);
  });

  it("does not write over a note that changed while it was being typed", async () => {
    const socket = live();
    mocks.canvas.updateItems.mockResolvedValue({ items: [{ id: "i2", status: "stale", item: { ...note, noteText: "Theirs", rowVersion: 4 } }] });
    setUp();
    (await item("Keep the pause")).focus();
    press("Enter");
    fireEvent.change(await screen.findByRole("textbox", { name: "Note text" }), { target: { value: "Mine" } });
    mocks.canvas.get.mockResolvedValue(board([task(), { ...note, noteText: "Theirs", rowVersion: 4 }]));
    socket.receive("canvas:changed", changed({ itemIds: ["i2"] }));
    await item("Theirs");
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(mocks.canvas.updateItems).toHaveBeenCalled());
    expect(mocks.canvas.updateItems.mock.calls[0]![1]).toEqual([{ id: "i2", expectedRowVersion: 1, noteText: "Mine" }]);
    expect((screen.getByRole("textbox", { name: "Note text" }) as HTMLTextAreaElement).value).toBe("Mine");
  });
});

describe("where a new card goes", () => {
  const size = { width: 240, height: 184 };
  const at = (x: number, y: number) => ({ x, y, ...size });
  const covers = (a: { x: number; y: number }, b: ReturnType<typeof at>) => a.x < b.x + b.width && b.x < a.x + size.width && a.y < b.y + b.height && b.y < a.y + size.height;

  it("is the place asked for when that is clear", () => {
    expect(freeSpot([at(600, 600)], { x: 10.4, y: 0 }, size)).toEqual({ x: 10, y: 0 });
  });

  it("covers no other card", () => {
    const held = [at(0, 0)];
    for (let i = 0; i < 20; i++) {
      const spot = freeSpot(held, { x: 40, y: 20 }, size);
      expect(held.filter((card) => covers(spot, card))).toEqual([]);
      held.push({ ...spot, ...size });
    }
  });
});

describe("comments and notes of a card", () => {
  const open = async (title: string) => {
    (await item(title)).focus();
    press("Enter");
  };

  it("keeps a half-written comment when another card is opened", async () => {
    stubBoardDom({ width: 1440 });
    setUp();
    await open("Keep the pause");
    fireEvent.change(await screen.findByLabelText("Comment on this card"), { target: { value: "Half a thought" } });
    await open("Grade reel 2");
    expect((screen.getByLabelText("Comment on this card") as HTMLTextAreaElement).value).toBe("");
    await open("Keep the pause");
    expect((screen.getByLabelText("Comment on this card") as HTMLTextAreaElement).value).toBe("Half a thought");
  });

  it("says which card each comment on the whole canvas is about", async () => {
    mocks.canvas.notes.mockResolvedValue({ comments: [{ id: "n1", itemId: "i1", parentId: null, plainText: "Warmer", author: { name: "Maya" }, createdAt: "2026-12-01T00:00:00Z" }], nextCursor: null });
    setUp();
    await item("Grade reel 2");
    fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    expect(await screen.findByText("Maya · on Grade reel 2")).toBeTruthy();
  });
});
