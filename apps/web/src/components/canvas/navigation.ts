import type { CanvasItem, CanvasKind } from "./types";

export const KIND_LABEL: Record<CanvasKind, string> = {
  storyboard_frame: "Frame",
  script_block: "Script block",
  project_file: "Raw clip",
  deliverable: "Cut",
  note: "Note",
  task: "Task",
};

export const NOT_AVAILABLE = "Not available";

/** What a screen reader says: kind, title, state. Of what is not available, not even the kind. */
export function itemName({ kind, view }: CanvasItem): string {
  if (!view) return NOT_AVAILABLE;
  return `${KIND_LABEL[kind]}: ${view.title}${view.state ? `, ${view.state.label}` : ""}`;
}

/**
 * By place, as a page is read: row by row, and from the left in each. People do not put cards
 * in line to the pixel, so a row is what begins above the middle of its topmost card.
 */
export function readingOrder(items: readonly CanvasItem[]): CanvasItem[] {
  const rows: CanvasItem[][] = [];
  for (const item of [...items].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))) {
    const row = rows.at(-1);
    const top = row?.[0];
    if (row && top && item.y < top.y + top.height / 2) row.push(item);
    else rows.push([item]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x || a.y - b.y || a.id.localeCompare(b.id)));
}

/** One step in the direction of each arrow key. */
export const ARROWS = {
  ArrowLeft: { x: -1, y: 0, word: "left" },
  ArrowRight: { x: 1, y: 0, word: "right" },
  ArrowUp: { x: 0, y: -1, word: "up" },
  ArrowDown: { x: 0, y: 1, word: "down" },
} as const;
export type ArrowKey = keyof typeof ARROWS;
export const isArrow = (key: string): key is ArrowKey => Object.hasOwn(ARROWS, key);

/** How much worse a step to the side is than one straight ahead. */
const ASIDE = 3;

/** The nearest item in the direction of the key, from middle to middle. */
export function neighbour(items: readonly CanvasItem[], fromId: string, key: ArrowKey): CanvasItem | undefined {
  const from = items.find((item) => item.id === fromId);
  if (!from) return undefined;
  const { x, y } = ARROWS[key];
  let best: CanvasItem | undefined;
  let least = Infinity;
  for (const item of items) {
    const dx = item.x + item.width / 2 - from.x - from.width / 2;
    const dy = item.y + item.height / 2 - from.y - from.height / 2;
    const ahead = dx * x + dy * y;
    if (item === from || ahead <= 0) continue;
    const cost = ahead + ASIDE * Math.abs(dx * y + dy * x);
    if (cost < least) {
      least = cost;
      best = item;
    }
  }
  return best;
}
