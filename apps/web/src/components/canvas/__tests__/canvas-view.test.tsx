import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { unnamed } from "@/__tests__/names";
import { renderWithTooltips } from "@/__tests__/render";
import { CanvasView, type CanvasViewProps } from "../canvas-view";
import type { CanvasItem } from "../types";
import { cut, stubBoardDom } from "./board-dom";

// The first load of the library takes longer than a test waits for it.
beforeAll(() => import("../canvas-board"));

let media: ReturnType<typeof stubBoardDom>;
beforeEach(() => {
  media = stubBoardDom();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const note: CanvasItem = {
  id: "note", kind: "note", x: 640, y: 0, width: 240, height: 128,
  view: { title: "Colder in the second half", state: null, playable: false },
};
const ITEMS = [cut(0, 0), cut(1, 0), note, cut(0, 1), cut(1, 1), cut(30, 0)];
const EDGES = [{ id: "e", from: "c0-0", to: "c1-0", style: "arrow" as const }];

function setUp(props: Partial<CanvasViewProps> = {}) {
  const requestPlayback = vi.fn(async (id: string) => `blob:clip-${id}`);
  const onMove = vi.fn();
  renderWithTooltips(<CanvasView items={ITEMS} edges={EDGES} onMove={onMove} requestPlayback={requestPlayback} {...props} />);
  return { requestPlayback, onMove };
}
const board = () => screen.findByRole("application", { name: /^Canvas/ });
const item = (title: string) => screen.findByRole("group", { name: new RegExp(`: ${title},`) });
const videos = () => document.querySelectorAll("video");
const press = (key: string, extra = {}) => fireEvent.keyDown(document.activeElement!, { key, ...extra });
const focused = () => document.activeElement?.getAttribute("data-id");

describe("the board", () => {
  it("shows the items on screen, by name, and leaves out what is far off", async () => {
    setUp();
    await board();
    expect(await item("Cut 0-0")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Note: Colder in the second half" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: /Cut 30-0/ })).toBeNull();
    expect(unnamed()).toEqual([]);
  });

  it("draws the arrows, and still does when the cards have been measured", async () => {
    setUp();
    await item("Cut 0-0");
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(document.querySelectorAll(".react-flow__edge")).toHaveLength(1);
  });

  it("shows everything on one press, what was far off too, without the library's warning", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Within reach of the floor of the zoom: further than that, no press shows it all at once.
    setUp({ items: [...ITEMS.slice(0, -1), cut(8, 0)] });
    await item("Cut 0-0");
    fireEvent.click(screen.getByRole("button", { name: "Show everything" }));
    expect(await item("Cut 8-0")).toBeTruthy();
    expect(screen.getAllByRole("group")).toHaveLength(ITEMS.length);
    // The other one it gives here is about styles, which jsdom does not load.
    expect(warn.mock.calls.flat().filter((text) => String(text).includes("getNodesBounds"))).toEqual([]);
  });

  it("keeps the library's small attribution", async () => {
    setUp();
    await board();
    expect(screen.getByRole("link", { name: "React Flow attribution" })).toBeTruthy();
  });

  it("says nothing of an item that is not available but that", async () => {
    setUp({ items: [cut(0, 0, { view: null })] });
    const card = await screen.findByRole("group", { name: "Not available" });
    expect(card.textContent).toBe("Not available");
    expect(within(card).queryByRole("button")).toBeNull();
  });
});

describe("one player", () => {
  it("has no video and has asked for none before a click", async () => {
    const { requestPlayback } = setUp();
    await item("Cut 0-0");
    expect(videos()).toHaveLength(0);
    expect(requestPlayback).not.toHaveBeenCalled();
  });

  it("moves from card to card: never two, and the last one let go of", async () => {
    const { requestPlayback } = setUp();
    let most = 0;
    const watch = new MutationObserver(() => { most = Math.max(most, videos().length); });
    watch.observe(document.body, { childList: true, subtree: true });
    for (const title of ["Cut 0-0", "Cut 1-0", "Cut 0-1"]) {
      fireEvent.click(within(await item(title)).getByRole("button", { name: `Play ${title}` }));
      await waitFor(async () => expect(within(await item(title)).getByLabelText(`Player: ${title}`)).toBeTruthy());
      expect(videos()).toHaveLength(1);
    }
    watch.disconnect();
    expect(most).toBe(1);
    expect(requestPlayback.mock.calls.map(([id]) => id)).toEqual(["c0-0", "c1-0", "c0-1"]);
    expect(media.play).toHaveBeenCalledTimes(3);
    expect(media.pause).toHaveBeenCalledTimes(2);
    expect(media.load).toHaveBeenCalledTimes(2);
  });

  it("plays the last one asked for when an earlier answer comes late", async () => {
    const answers: Record<string, (url: string) => void> = {};
    setUp({ requestPlayback: (id) => new Promise((resolve) => { answers[id] = resolve; }) });
    fireEvent.click(within(await item("Cut 0-0")).getByRole("button", { name: /Play/ }));
    fireEvent.click(within(await item("Cut 1-0")).getByRole("button", { name: /Play/ }));
    await act(async () => answers["c1-0"]!("blob:second"));
    await act(async () => answers["c0-0"]!("blob:first"));
    expect([...videos()].map((video) => video.src)).toEqual(["blob:second"]);
  });

  it("stops when its card leaves the screen, and does not start again by itself", async () => {
    setUp({ items: [cut(0, 0), cut(0, 30)], edges: [] });
    fireEvent.click(within(await item("Cut 0-0")).getByRole("button", { name: /Play/ }));
    await waitFor(() => expect(videos()).toHaveLength(1));
    (await item("Cut 0-0")).focus();
    press("End");
    await waitFor(() => expect(focused()).toBe("c0-30"));
    expect(videos()).toHaveLength(0);
    press("Home");
    await waitFor(() => expect(focused()).toBe("c0-0"));
    expect(videos()).toHaveLength(0);
  });

  it("says so in words when there is nothing to play", async () => {
    setUp({ requestPlayback: () => Promise.reject(new Error("secret internals")) });
    fireEvent.click(within(await item("Cut 0-0")).getByRole("button", { name: /Play/ }));
    expect(await screen.findByText("This video could not be played.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("secret internals");
    expect(videos()).toHaveLength(0);
  });

  it("can be asked for again on the same card", async () => {
    const requestPlayback = vi.fn<(id: string) => Promise<string>>().mockRejectedValueOnce(new Error("no")).mockResolvedValue("blob:clip");
    setUp({ requestPlayback });
    fireEvent.click(within(await item("Cut 0-0")).getByRole("button", { name: /Play/ }));
    const again = await screen.findByRole("button", { name: "Try again" });
    again.focus();
    fireEvent.click(again);
    expect(focused()).toBe("c0-0");
    await waitFor(() => expect(videos()).toHaveLength(1));
    expect(requestPlayback.mock.calls).toEqual([["c0-0"], ["c0-0"]]);
  });
});

describe("the keyboard", () => {
  it("goes on from the card that was clicked, also when its button gave way to the player", async () => {
    setUp();
    const button = within(await item("Cut 0-0")).getByRole("button", { name: /Play/ });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(videos()).toHaveLength(1));
    expect(focused()).toBe("c0-0");
    press("ArrowRight");
    expect(focused()).toBe("c1-0");
  });

  it("goes on from the card whose picture was pressed to drag it", async () => {
    setUp();
    // The press gives the focus to the button; a drag ends without a click.
    within(await item("Cut 0-0")).getByRole("button", { name: /Play/ }).focus();
    expect(focused()).toBe("c0-0");
    press("ArrowRight");
    expect(focused()).toBe("c1-0");
  });

  it("moves the focus with the arrows, Home and End, also to what was off screen", async () => {
    setUp();
    (await item("Cut 0-0")).focus();
    press("ArrowRight");
    expect(focused()).toBe("c1-0");
    press("ArrowDown");
    expect(focused()).toBe("c1-1");
    press("ArrowLeft");
    expect(focused()).toBe("c0-1");
    press("ArrowUp");
    expect(focused()).toBe("c0-0");
    press("End");
    await waitFor(() => expect(focused()).toBe("c1-1"));
  });

  it("goes with Tab through the items by position and out after the last", async () => {
    setUp({ items: [cut(1, 0), cut(0, 0), cut(30, 0)], edges: [] });
    (await board()).focus();
    press("Tab");
    expect(focused()).toBe("c0-0");
    press("Tab");
    expect(focused()).toBe("c1-0");
    press("Tab");
    await waitFor(() => expect(focused()).toBe("c30-0"));
    // Not prevented: the browser takes the focus on.
    expect(press("Tab")).toBe(true);
    press("Tab", { shiftKey: true });
    await waitFor(() => expect(focused()).toBe("c1-0"));
  });

  it("starts from the board itself when no item is on screen", async () => {
    setUp({ items: [cut(30, 0)], edges: [] });
    (await board()).focus();
    press("ArrowRight");
    await waitFor(() => expect(focused()).toBe("c30-0"));
  });

  it("plays and stops with Enter, and leaves with Escape", async () => {
    setUp();
    (await item("Cut 0-0")).focus();
    press("Enter");
    await waitFor(() => expect(videos()).toHaveLength(1));
    press("Escape");
    expect(videos()).toHaveLength(0);
    expect(focused()).toBe("c0-0");
    press("Escape");
    expect(screen.getByRole("toolbar", { name: "Canvas" }).contains(document.activeElement)).toBe(true);
  });

  it("leaves the controls of a playing video with Escape: it stops, and its item has the focus", async () => {
    setUp();
    (await item("Cut 0-0")).focus();
    press("Enter");
    // On the video itself: jsdom gives it no focus.
    fireEvent.keyDown(await screen.findByLabelText("Player: Cut 0-0"), { key: "Escape" });
    expect(videos()).toHaveLength(0);
    expect(focused()).toBe("c0-0");
  });

  it("does not go back to an item that left the screen once another has the focus", async () => {
    setUp({ items: [cut(0, 0), cut(8, 0), cut(9, 0)], edges: [] });
    (await item("Cut 0-0")).focus();
    // Off the screen by the pointer, which leaves the focus with the board, waiting for it.
    fireEvent.wheel(document.querySelector(".react-flow__renderer")!, { deltaX: 5_120 });
    const other = await item("Cut 8-0");
    await waitFor(() => expect(screen.queryByRole("group", { name: /Cut 0-0/ })).toBeNull());
    expect(document.activeElement).toBe(await board());
    fireEvent.click(within(other).getByText("Cut 8-0"));
    expect(focused()).toBe("c8-0");
    fireEvent.click(screen.getByRole("button", { name: "Show everything" }));
    await item("Cut 0-0");
    expect(focused()).toBe("c8-0");
  });

  it("moves the item itself with Shift and an arrow, and says so each time", async () => {
    const { onMove } = setUp();
    (await item("Cut 0-0")).focus();
    press("ArrowRight", { shiftKey: true });
    expect(onMove).toHaveBeenCalledWith([{ id: "c0-0", x: 16, y: 0 }]);
    expect(focused()).toBe("c0-0");
    // With its place: the same words again would not be read out.
    expect(screen.getByRole("status").textContent).toBe("Cut 0-0 moved right, to 16, 0");
  });

  it("leaves other keys and those with Ctrl to the browser", async () => {
    setUp();
    (await item("Cut 0-0")).focus();
    expect(press("a")).toBe(true);
    expect(press("ArrowRight", { ctrlKey: true })).toBe(true);
    expect(focused()).toBe("c0-0");
  });
});

describe("the pointer", () => {
  it("drags an item, and tells where it was dropped once", async () => {
    const { onMove } = setUp();
    const card = await item("Cut 0-0");
    const pointer = (type: "mouseDown" | "mouseMove" | "mouseUp", target: Element | Window, clientX: number, clientY: number) => {
      const event = createEvent[type](target, { clientX, clientY, button: 0 });
      // The library follows the pointer on the event's window, which jsdom does not take from a test.
      Object.defineProperty(event, "view", { value: window });
      fireEvent(target, event);
    };
    pointer("mouseDown", card, 100, 100);
    pointer("mouseMove", window, 110, 110);
    pointer("mouseMove", window, 180, 140);
    expect(onMove).not.toHaveBeenCalled();
    pointer("mouseUp", window, 180, 140);
    expect(onMove).toHaveBeenCalledTimes(1);
    const [[move]] = onMove.mock.calls[0]!;
    expect(move.id).toBe("c0-0");
    expect(move.x).toBeGreaterThan(50);
    expect(move.y).toBeGreaterThan(20);
    expect(card.style.transform).toBe(`translate(${move.x}px, ${move.y}px)`);
  });
});

describe("the list", () => {
  it("keeps the focus on the switch when the view changes", async () => {
    setUp();
    for (const [now, next] of [["Show as list", "Show as board"], ["Show as board", "Show as list"]]) {
      const button = await screen.findByRole("button", { name: now });
      button.focus();
      fireEvent.click(button);
      expect(document.activeElement).toBe(await screen.findByRole("button", { name: next }));
    }
  });

  it("stops a video from its own controls with Escape, and the focus stays in the row", async () => {
    setUp();
    fireEvent.click(await screen.findByRole("button", { name: "Show as list" }));
    fireEvent.click(screen.getByRole("button", { name: "Play Cut 0-0" }));
    // On the video itself: jsdom gives it no focus.
    fireEvent.keyDown(await screen.findByLabelText("Player: Cut 0-0"), { key: "Escape" });
    expect(videos()).toHaveLength(0);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Play Cut 0-0" }));
  });

  it("has the same items, in reading order, with what each leads to", async () => {
    setUp();
    fireEvent.click(await screen.findByRole("button", { name: "Show as list" }));
    const rows = within(screen.getByRole("table", { name: "Items on the canvas" })).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(ITEMS.length);
    expect(rows[0]!.textContent).toContain("Cut 0-0");
    expect(within(rows[0]!).getByText("Leads to Cut 1-0")).toBeTruthy();
    expect(rows[1]!.textContent).toContain("Cut 1-0");
  });

  it("plays in the row, still with one player", async () => {
    setUp();
    fireEvent.click(await screen.findByRole("button", { name: "Show as list" }));
    for (const title of ["Cut 0-0", "Cut 30-0"]) {
      fireEvent.click(screen.getByRole("button", { name: `Play ${title}` }));
      await waitFor(() => expect(screen.getByLabelText(`Player: ${title}`)).toBeTruthy());
      expect(videos()).toHaveLength(1);
    }
    fireEvent.click(screen.getByRole("button", { name: "Stop Cut 30-0" }));
    expect(videos()).toHaveLength(0);
  });

  it("is what a small screen starts with, and the board is one press away, to look at only", async () => {
    vi.unstubAllGlobals();
    stubBoardDom({ width: 390, height: 700, isWide: false });
    const { onMove } = setUp();
    expect(await screen.findByRole("table")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show as board" }));
    const card = await item("Cut 0-0");
    card.focus();
    press("ArrowRight", { shiftKey: true });
    expect(onMove).not.toHaveBeenCalled();
    // The library lets nothing in a card be pressed when it cannot be moved. Play still can.
    expect(card.style.pointerEvents).toBe("none");
    expect(within(card).getByRole("button", { name: "Play Cut 0-0" }).closest(".pointer-events-auto")).not.toBeNull();
  });
});

describe("what can be hit", () => {
  it("is 44px at least: every button of the board and of the list", async () => {
    setUp();
    await item("Cut 0-0");
    const isLarge = (node: HTMLElement) => /(^|\s)min-h-11(\s|$)/.test(node.className) && /(^|\s)min-w-11(\s|$)/.test(node.className);
    const small = () => screen.getAllByRole("button").filter((node) => !isLarge(node)).map((node) => node.outerHTML.slice(0, 120));
    expect(small()).toEqual([]);
    // The library's link, too: its rule, for any pointer.
    const css = readFileSync(path.resolve(import.meta.dirname, "../canvas-board.css"), "utf8");
    expect(css).not.toContain("@media");
    expect(/\.react-flow__attribution a \{[^}]*\}/.exec(css)![0]).toMatch(/min-width: 44px;\s+min-height: 44px;/);
    fireEvent.click(screen.getByRole("button", { name: "Show as list" }));
    expect(small()).toEqual([]);
  });
});
