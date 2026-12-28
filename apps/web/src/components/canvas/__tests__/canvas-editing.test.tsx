import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { unnamed } from "@/__tests__/names";
import { renderWithTooltips } from "@/__tests__/render";
import { CanvasView, type CanvasViewProps } from "../canvas-view";
import { activeCluster, MIN_ZOOM } from "../navigation";
import type { CanvasItem } from "../types";
import { cut, stubBoardDom } from "./board-dom";

beforeAll(() => import("../canvas-board"));
beforeEach(() => void stubBoardDom());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const note: CanvasItem = { id: "note", kind: "note", x: 640, y: 0, width: 240, height: 128, view: { title: "Keep the pause", state: null, playable: false } };

function setUp(props: Partial<CanvasViewProps> = {}) {
  const calls = { onRemove: vi.fn(), onConnect: vi.fn(), onOpen: vi.fn() };
  renderWithTooltips(<CanvasView items={[cut(0, 0), cut(1, 0), note]} edges={[]} requestPlayback={async () => "blob:clip"} {...calls} {...props} />);
  return calls;
}
const item = (title: string) => screen.findByRole("group", { name: new RegExp(`: ${title}`) });
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
const zoom = () => Number(/scale\(([\d.]+)\)/.exec(document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform)![1]);

describe("how far a board goes out", () => {
  it("stops where Play is still 44px", async () => {
    expect(MIN_ZOOM).toBeGreaterThanOrEqual(0.33);
    expect(MIN_ZOOM).toBeLessThanOrEqual(0.35);
    setUp();
    await item("Cut 0-0");
    for (let press = 0; press < 20; press++) fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    await vi.waitFor(() => expect(zoom()).toBeCloseTo(MIN_ZOOM));
  });

  it("opens a small board whole and a large one on its busiest part", () => {
    expect(activeCluster([cut(0, 0), cut(1, 1)])).toEqual(["c0-0", "c1-1"]);
    const large = [cut(0, 0), cut(40, 20), cut(41, 20), cut(40, 21)];
    expect(activeCluster(large)).toEqual(["c40-20", "c41-20", "c40-21"]);
  });
});

describe("changing a board with the keys", () => {
  it("removes with Delete, opens with Enter what plays nothing, and draws an arrow with L", async () => {
    const { onRemove, onConnect, onOpen } = setUp();
    (await item("Keep the pause")).focus();
    press("Enter");
    expect(onOpen).toHaveBeenCalledWith("note");

    (await item("Cut 0-0")).focus();
    press("l");
    press("ArrowRight");
    press("Enter");
    expect(onConnect).toHaveBeenCalledWith("c0-0", "c1-0");

    press("Delete");
    expect(onRemove).toHaveBeenCalledWith("c1-0");
    expect(unnamed()).toEqual([]);
  });

  it("draws no arrow after Escape", async () => {
    const { onConnect } = setUp();
    (await item("Cut 0-0")).focus();
    press("l");
    press("Escape");
    press("ArrowRight");
    press("Enter");
    expect(onConnect).not.toHaveBeenCalled();
  });

  it("is only to look at on a phone, where the list comes first", async () => {
    vi.unstubAllGlobals();
    stubBoardDom({ width: 390, isWide: false });
    const { onOpen } = setUp();
    fireEvent.click(await screen.findByRole("button", { name: "Keep the pause" }));
    expect(onOpen).toHaveBeenCalledWith("note");
    fireEvent.click(screen.getByRole("button", { name: "Show as board" }));
    await item("Cut 0-0");
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Arrow" })).toBeNull();
  });
});
