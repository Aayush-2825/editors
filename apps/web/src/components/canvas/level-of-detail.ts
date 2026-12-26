import type { CanvasItem } from "./types";

/** Below this zoom a card is a flat block with a title (CANVAS-MODE-PLAN section 8). */
const FLAT_BELOW = 0.25;
/** The most pictures on screen at once. One more, and the cards are flat blocks as well. */
export const MAX_POSTERS = 60;
/** They come back below this many, so that a card at the edge does not turn them on and off. */
const POSTERS_AGAIN = 48;

export interface Screen {
  /** Left, top and zoom of the board on the screen. */
  transform: readonly [number, number, number];
  width: number;
  height: number;
}

/** Whether any of the item is on the screen. */
export function isOnScreen({ x, y, width, height }: CanvasItem, screen: Screen): boolean {
  const [left, top, zoom] = screen.transform;
  return (
    (x + width) * zoom + left > 0 && x * zoom + left < screen.width && (y + height) * zoom + top > 0 && y * zoom + top < screen.height
  );
}

/** Whether the cards are flat blocks, for which no picture is asked. */
export function isFlat({ items, wasFlat, ...screen }: Screen & { items: readonly CanvasItem[]; wasFlat: boolean }): boolean {
  if (screen.transform[2] < FLAT_BELOW) return true;
  const most = wasFlat ? POSTERS_AGAIN : MAX_POSTERS;
  let posters = 0;
  for (const item of items) {
    if (item.view?.posterUrl && isOnScreen(item, screen) && ++posters > most) return true;
  }
  return false;
}
