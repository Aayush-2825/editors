/** The places a card can be put, and how the mouse and the arrows find them. */
import type { WorkflowStatusRow, WorkspaceTaskRow } from "@/lib/api-client";
import type { Board, Neighbours } from "./board-api";

/** A gap in a lane, counted without the card that is held. */
export interface Place {
  status: WorkflowStatusRow;
  /** The lane's cards without the one that is held. */
  others: WorkspaceTaskRow[];
  index: number;
}

/** A gap as it is registered with dnd-kit: above a card, or after the last one. */
export interface Slot {
  id: string;
  lane: number;
  index: number;
}

export const slotAbove = (taskId: string) => `above:${taskId}`;
export const slotAtEnd = (statusId: string) => `end:${statusId}`;

export const findCard = (board: Board | undefined, id: string) =>
  Object.values(board?.columns ?? {})
    .flatMap((lane) => lane.tasks)
    .find((task) => task.id === id);

/** The place a slot stands for on the board as it is now; null when it is gone. */
export function placeOf(board: Board, heldId: string, slotId: string): Place | null {
  for (const status of board.statuses) {
    const others = (board.columns[status.id]?.tasks ?? []).filter((task) => task.id !== heldId);
    if (slotId === slotAtEnd(status.id)) return { status, others, index: others.length };
    const index = others.findIndex((task) => slotId === slotAbove(task.id));
    if (index >= 0) return { status, others, index };
  }
  return null;
}

/** A place on the board as it is now: above the card that it was above, or else at the end of its lane. */
export function placeNow(board: Board, heldId: string, { status, others, index }: Place): Place | null {
  const next = others[index];
  const above = next ? placeOf(board, heldId, slotAbove(next.id)) : null;
  return above?.status.id === status.id ? above : placeOf(board, heldId, slotAtEnd(status.id));
}

/** The slot a card is in before it is moved. */
export function ownSlot(board: Board, task: WorkspaceTaskRow): string {
  const tasks = board.columns[task.statusId]?.tasks ?? [];
  const next = tasks[tasks.findIndex(({ id }) => id === task.id) + 1];
  return next ? slotAbove(next.id) : slotAtEnd(task.statusId);
}

export const neighboursAt = ({ others, index }: Place): Neighbours => ({
  afterId: others[index - 1]?.id ?? null,
  beforeId: others[index]?.id ?? null,
});

/** Where an arrow leads: a place up or down, or as far down in the lane beside. */
export function step(slots: readonly Slot[], from: string | null, code: string): string | null {
  const at = slots.find(({ id }) => id === from);
  if (!at) return null;
  const sideways = { ArrowLeft: -1, ArrowRight: 1 }[code] ?? 0;
  const down = { ArrowUp: -1, ArrowDown: 1 }[code] ?? 0;
  if (!sideways && !down) return null;
  const lane = slots.filter((slot) => slot.lane === at.lane + sideways);
  const index = Math.min(at.index + down, lane.length - 1);
  return lane.find((slot) => slot.index === index)?.id ?? null;
}

/** As far beside a lane as still counts as in it: half the space between two. */
const REACH = 12;

/** The gap under the pointer: above the first card of that lane whose middle is below it. */
export function slotUnder(
  slots: readonly (Slot & { rect: { left: number; right: number; top: number; height: number } })[],
  pointer: { x: number; y: number },
): string | null {
  const [slot] = slots
    .filter(({ rect }) => pointer.x >= rect.left - REACH && pointer.x <= rect.right + REACH)
    .sort((a, b) => a.lane - b.lane || a.index - b.index)
    .filter(({ id, rect }) => id.startsWith("end:") || pointer.y < rect.top + rect.height / 2);
  return slot?.id ?? null;
}
