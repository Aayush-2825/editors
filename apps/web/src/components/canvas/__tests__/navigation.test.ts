import { describe, expect, it } from "vitest";
import { itemName, neighbour, readingOrder } from "../navigation";
import { isFlat, MAX_POSTERS } from "../level-of-detail";
import { cut } from "./board-dom";

const grid = [cut(1, 1), cut(0, 0), cut(2, 0), cut(1, 0), cut(0, 1)];

describe("reading order", () => {
  it("goes by row and then from left to right, whatever order the items came in", () => {
    expect(readingOrder(grid).map((item) => item.id)).toEqual(["c0-0", "c1-0", "c2-0", "c0-1", "c1-1"]);
  });
});

describe("reading order of cards a little out of line, as people place them", () => {
  it("keeps a row together as long as each begins above the middle of its first", () => {
    const at = (id: string, x: number, y: number) => cut(0, 0, { id, x, y });
    const items = [at("c", 640, 2), at("a", 0, 39), at("b", 320, 18), at("e", 320, 285), at("d", 0, 310)];
    expect(readingOrder(items).map((item) => item.id)).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("the item beside another", () => {
  it.each([
    ["ArrowRight", "c1-0"],
    ["ArrowDown", "c0-1"],
    ["ArrowLeft", undefined],
    ["ArrowUp", undefined],
  ] as const)("%s from the top left", (key, expected) => {
    expect(neighbour(grid, "c0-0", key)?.id).toBe(expected);
  });

  it("prefers what is straight ahead to what is nearer but off to the side", () => {
    const items = [cut(0, 0), cut(2, 0), cut(0, 0, { id: "aside", x: 260, y: 400 })];
    expect(neighbour(items, "c0-0", "ArrowRight")?.id).toBe("c2-0");
  });

  it("finds nothing from an item that has gone", () => {
    expect(neighbour(grid, "gone", "ArrowRight")).toBeUndefined();
  });
});

describe("the spoken name", () => {
  it("is the kind, the title and the state", () => {
    expect(itemName(cut(0, 0))).toBe("Cut: Cut 0-0, Approved");
  });

  it("does not say the kind of what is not available", () => {
    expect(itemName(cut(0, 0, { view: null }))).toBe("Not available");
  });
});

describe("when cards are flat blocks", () => {
  const screen = { width: 1200, height: 800 };
  const at = (zoom: number, items = grid, wasFlat = false) => isFlat({ items, transform: [0, 0, zoom], ...screen, wasFlat });

  it("is below a quarter", () => {
    expect(at(0.25)).toBe(false);
    expect(at(0.24)).toBe(true);
  });

  it("is also when more pictures than the budget would be on screen, and not again just below it", () => {
    const row = (count: number) => Array.from({ length: count }, (_, i) => cut(0, 0, { id: `i${i}`, x: i, y: i }));
    expect(at(1, row(MAX_POSTERS))).toBe(false);
    expect(at(1, row(MAX_POSTERS + 1))).toBe(true);
    expect(at(1, row(MAX_POSTERS), true)).toBe(true);
    expect(at(1, row(10), true)).toBe(false);
  });

  it("does not count pictures off the screen, nor items without one", () => {
    const away = Array.from({ length: 100 }, (_, i) => cut(0, 0, { id: `a${i}`, x: 5000 }));
    const plain = Array.from({ length: 100 }, (_, i) => cut(0, 0, { id: `p${i}`, view: { ...cut(0, 0).view!, posterUrl: null } }));
    expect(at(1, [...away, ...plain])).toBe(false);
  });
});
