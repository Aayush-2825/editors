import type { StatusName } from "@/components/ui/status";

/** The kinds of CANVAS-MODE-PLAN section 4. */
export const CANVAS_KINDS = ["storyboard_frame", "script_block", "script", "project_file", "deliverable", "note", "task", "comment", "section"] as const;
export type CanvasKind = (typeof CANVAS_KINDS)[number];

/** What the reader may see of what an item stands for. It never holds the address of a video. */
export interface CanvasItemView {
  title: string;
  state: { status: StatusName; label: string } | null;
  /** The words of a script block. */
  text?: string;
  posterUrl?: string | null;
  durationMs?: number;
  version?: number;
  playable: boolean;
}

/** Where a thing is, in board units, and its view. `null`: not available, and nothing more is known. */
export interface CanvasItem {
  id: string;
  kind: CanvasKind;
  x: number;
  y: number;
  width: number;
  height: number;
  view: CanvasItemView | null;
}

export interface CanvasEdge {
  id: string;
  from: string;
  to: string;
  style: "line" | "arrow";
}

export type CanvasMove = Pick<CanvasItem, "id" | "x" | "y">;
