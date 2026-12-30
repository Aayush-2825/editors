import type { CanvasEdge, CanvasItem, CanvasItemView, CanvasKind } from "../types";

export interface BoardSize {
  items: number;
  posters: number;
  edges: number;
}

/** The same numbers every time, so that two measurements are of the same board. */
function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

const PICTURED = ["deliverable", "project_file", "storyboard_frame"] as const;
const PLAIN = ["script_block", "note", "task", "deliverable", "script", "comment", "section"] as const;
const CELL = { width: 320, height: 280 };

const VIEWS: Record<CanvasKind, (n: number) => Omit<CanvasItemView, "posterUrl">> = {
  deliverable: (n) => ({
    title: `Launch film, cut ${n}`,
    state: n % 3 ? { status: "success", label: "Approved" } : { status: "attention", label: "Waiting for client" },
    durationMs: 30_000 + n * 700,
    version: (n % 5) + 1,
    playable: true,
  }),
  project_file: (n) => ({ title: `A${String(n).padStart(4, "0")}_interview.mov`, state: { status: "neutral", label: "Ready" }, durationMs: 90_000 + n * 1_300, playable: true }),
  script: (n) => ({ title: `Launch script, draft ${n}`, state: null, playable: false }),
  section: (n) => ({ title: `Act ${n}`, state: null, playable: false }),
  comment: (n) => ({ title: `Reviewer ${n}`, state: null, text: "Hold the last shot a beat longer.", playable: false }),
  storyboard_frame: (n) => ({ title: `Frame ${n}: wide, the door opens`, state: null, playable: false }),
  script_block: (n) => ({
    title: `Scene ${n}`,
    state: null,
    text: "The workshop before dawn. A single lamp. She sets the first part on the bench and listens for the street.",
    playable: false,
  }),
  note: (n) => ({ title: `Colder in the second half, see reference ${n}. Keep the pause before the title.`, state: null, playable: false }),
  task: (n) => ({ title: `Clean up the dialogue in reel ${n}`, state: { status: "progress", label: "In progress" }, playable: false }),
};

/** A board in rows, a little out of line, with its pictures spread over it. */
export function fakeBoard({ items: count, posters, edges: arrows }: BoardSize, posterUrl: (index: number) => string) {
  const random = randomFrom(7);
  const columns = Math.max(1, Math.ceil(Math.sqrt(count * 1.4)));
  const items: CanvasItem[] = [];
  let pictures = 0;
  for (let i = 0; i < count; i++) {
    const hasPicture = Math.floor(((i + 1) * posters) / count) > pictures;
    const kind = hasPicture ? PICTURED[pictures % PICTURED.length]! : PLAIN[i % PLAIN.length]!;
    items.push({
      id: `item-${i}`,
      kind,
      x: (i % columns) * CELL.width + Math.round(random() * 40),
      y: Math.floor(i / columns) * CELL.height + Math.round(random() * 40),
      width: 240,
      height: kind === "note" || kind === "task" || kind === "script_block" || kind === "script" || kind === "comment" ? 128 : 184,
      view: { ...VIEWS[kind](i), posterUrl: hasPicture ? posterUrl(pictures++) : null },
    });
  }

  // Each to one of its neighbours; round after round, until there are as many as were asked for.
  const steps = [1, columns, columns + 1, columns - 1, 2, 2 * columns].filter((step) => step > 0);
  const edges = new Map<string, CanvasEdge>();
  for (const step of steps) {
    // Spread over the whole board in the last round, not only over its top.
    const left = arrows - edges.size;
    const every = Math.max(1, Math.floor((count - step) / Math.max(1, left)));
    for (let i = 0; i + step < count && edges.size < arrows; i += every) {
      const id = `item-${i} item-${i + step}`;
      edges.set(id, { id, from: `item-${i}`, to: `item-${i + step}`, style: i % 4 ? "arrow" : "line" });
    }
  }
  return { items, edges: [...edges.values()] };
}
