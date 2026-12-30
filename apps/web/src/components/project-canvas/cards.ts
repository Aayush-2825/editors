/**
 * What the team's board holds is ids. Here each becomes what a card shows, through the one
 * resolver: what it does not give is "Not available", and nothing else is known of it.
 */
import { CANVAS_ITEM_KINDS, REFERENCES_LIMIT, type CanvasItemKind, type CanvasItemWire, type Reference, type ResolvedReference } from "@repo/shared";
import type { CanvasItem, CanvasItemView } from "@/components/canvas/types";
import { api } from "@/lib/api-client";
import { REVIEW_STATUS } from "@/lib/review-status";

export function toReference({ kind, ref }: Pick<CanvasItemWire, "kind" | "ref">): Reference | null {
  if (!ref || kind === "note" || kind === "section") return null;
  return { kind: kind === "script_block" ? "script" : kind, id: ref.id, ...(ref.versionId ? { versionId: ref.versionId } : {}), ...(ref.blockId ? { blockId: ref.blockId } : {}) };
}

export const refKey = (ref: Reference) => [ref.kind, ref.id, ref.versionId ?? "", ref.blockId ?? ""].join(" ");

export async function resolveAll(refs: Reference[], signal?: AbortSignal) {
  const found = new Map<string, ResolvedReference>();
  for (let from = 0; from < refs.length; from += REFERENCES_LIMIT) {
    const batch = refs.slice(from, from + REFERENCES_LIMIT);
    const { items } = await api.resolveReferences(batch, signal);
    batch.forEach((ref, index) => found.set(refKey(ref), items[index] ?? { available: false }));
  }
  return found;
}

const plain = (title: string, more: Partial<CanvasItemView> = {}): CanvasItemView => ({ title, state: null, playable: false, ...more });

export function toView(kind: CanvasItemKind, resolved: ResolvedReference): CanvasItemView | null {
  if (!resolved.available) return null;
  switch (resolved.kind) {
    case "deliverable": {
      const { name, version, posterUrl, playable } = resolved.view;
      const status = version && REVIEW_STATUS[version.reviewStatus];
      return plain(name, { state: status && { status: status.tone, label: status.label }, posterUrl, durationMs: version?.durationMs ?? undefined, version: version?.versionNumber, playable });
    }
    case "project_file": {
      const { name, posterUrl, durationMs, playable, media } = resolved.view;
      const state = media === "ready" || media === "none" ? null : media === "failed" ? { status: "urgent" as const, label: "Preview failed" } : { status: "progress" as const, label: "Processing" };
      return plain(name, { state, posterUrl, durationMs: durationMs ?? undefined, playable });
    }
    case "storyboard_frame": {
      const { shotNumber, caption, imageUrl } = resolved.view;
      return plain(`Frame ${shotNumber}${caption ? `: ${caption}` : ""}`, { posterUrl: imageUrl });
    }
    case "script":
      // A block card shows its block; one whose block has gone is not the whole script.
      if (kind !== "script_block") return plain(resolved.view.title);
      return resolved.view.block ? plain(resolved.view.title, { text: resolved.view.block.text }) : null;
    case "task":
      return plain(resolved.view.title, { state: { status: "progress", label: resolved.view.status.label } });
    case "comment":
      return plain(resolved.view.authorName ?? "Comment", { text: resolved.view.plainText });
    default:
      return null;
  }
}

/** `found` is what has been asked so far; a card still on its way is not yet "Not available". */
export function toCanvasItem(item: CanvasItemWire, found: ReadonlyMap<string, ResolvedReference> | undefined): CanvasItem {
  const { id, kind, x, y, width, height } = item;
  const ref = toReference(item);
  const resolved = ref && found?.get(refKey(ref));
  const view = kind === "note" || kind === "section" ? plain(item.noteText ?? item.title ?? "") : resolved ? toView(kind, resolved) : plain("Loading");
  return { id, kind, x, y, width, height, view };
}

/** What a card to be put on the board points at. */
export interface CardSpec {
  kind: CanvasItemKind;
  ref?: { id: string; versionId?: string; blockId?: string };
  noteText?: string;
  title?: string;
}

const PICTURED = new Set<CanvasItemKind>(["deliverable", "project_file", "storyboard_frame"]);
export const cardSize = (kind: CanvasItemKind) => ({ width: 240, height: PICTURED.has(kind) ? 184 : 128 });

type Box = { x: number; y: number; width: number; height: number };
const GAP = 32;
/** How far to the right of the place asked for a card is put before a new row is begun. */
const ROW = 1600;

/** The place asked for, or the next one along, then below, where the card covers no other. */
export function freeSpot(items: readonly Box[], at: { x: number; y: number }, size: { width: number; height: number }) {
  const from = { x: Math.round(at.x), y: Math.round(at.y) };
  let { x, y } = from;
  for (;;) {
    const hit = items.find((item) => x < item.x + item.width && item.x < x + size.width && y < item.y + item.height && item.y < y + size.height);
    if (!hit) return { x, y };
    x = Math.round(hit.x + hit.width + GAP);
    if (x - from.x > ROW) {
      x = from.x;
      y += size.height + GAP;
    }
  }
}

export const DRAG_TYPE = "application/x-canvas-card";

/** A drop may come from anywhere: only what has the shape of a card is taken. */
export function readDragged(text: string): CardSpec | null {
  try {
    const { kind, ref } = JSON.parse(text) as CardSpec;
    if (!CANVAS_ITEM_KINDS.includes(kind) || kind === "note" || typeof ref?.id !== "string") return null;
    const { id, versionId, blockId } = ref;
    return { kind, ref: { id, ...(typeof versionId === "string" ? { versionId } : {}), ...(typeof blockId === "string" ? { blockId } : {}) } };
  } catch {
    return null;
  }
}
