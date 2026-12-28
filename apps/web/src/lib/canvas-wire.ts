/** What the canvas routes answer (CANVAS-MODE-PLAN §10). The team's board holds ids; outsiders get views. */
import type { CanvasEdgeStyle, CanvasEdgeWire, CanvasExternalItem, CanvasItemWire, CanvasPinSpace, CanvasPortalItem } from "@repo/shared";
import type { Perm } from "./api-client";

export interface CanvasBoardData {
  canvas: { id: string; rowVersion: number; publication: { id: string; number: number; publishedAt: string } | null } | null;
  items: CanvasItemWire[];
  edges: CanvasEdgeWire[];
  _perm: Perm;
}

/** A publication, or what one would hold. Cards are counted from 0; they have no ids of the board. */
export interface OutsideCanvas {
  number?: number;
  publishedAt?: string;
  items: CanvasExternalItem[];
  edges: { from: number; to: number; style: CanvasEdgeStyle }[];
}

/** The client portal's: each card with the token a comment on it has to carry. */
export type PortalCanvas = Omit<OutsideCanvas, "items"> & { items: CanvasPortalItem[] };

export type CanvasPin = { x: number; y: number; space: CanvasPinSpace } | null;

export interface CanvasNote {
  id: string;
  parentId: string | null;
  plainText: string | null;
  /** The card it hangs on: the board's id for the team, `ordinal` in a publication. */
  itemId?: string | null;
  ordinal: number | null;
  pin?: CanvasPin;
  author?: { kind: string; name: string | null };
  visibility?: "internal" | "client";
  createdAt: string;
  resolvedAt?: string | null;
}

export type OutsideCanvasComment = Pick<CanvasNote, "id" | "parentId" | "plainText" | "ordinal" | "createdAt">;

/** What a change to one card came to: `stale` carries the card as it is now. */
export type CanvasUpdateResult = { id: string; status: "ok" | "stale"; item: CanvasItemWire } | { id: string; status: "gone" };
