import { vi } from "vitest";
import type { CanvasItem } from "../types";

/** What the board asks of a browser and jsdom does not have: sizes, observers and a player. */
export function stubBoardDom({ width = 1200, height = 800, isWide = true } = {}) {
  vi.stubGlobal(
    "ResizeObserver",
    // Tells the size once, as a browser does: the library then measures the card anew.
    class {
      constructor(private readonly tell: ResizeObserverCallback) {}
      observe(target: Element) {
        queueMicrotask(() => this.tell([{ target } as ResizeObserverEntry], this));
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: isWide, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(height);
  HTMLElement.prototype.scrollTo ??= () => {};
  return {
    play: vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined),
    pause: vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {}),
    load: vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {}),
  };
}

const SIZE = { width: 240, height: 192 };

/** A cut at a place, 320 by 280 apart: `cut(1, 0)` is right of `cut(0, 0)`. */
export const cut = (column: number, row: number, extra: Partial<CanvasItem> = {}): CanvasItem => ({
  id: `c${column}-${row}`,
  kind: "deliverable",
  x: column * 320,
  y: row * 280,
  ...SIZE,
  view: {
    title: `Cut ${column}-${row}`,
    state: { status: "success", label: "Approved" },
    posterUrl: `blob:poster-${column}-${row}`,
    durationMs: 65_000,
    version: 2,
    playable: true,
  },
  ...extra,
});
