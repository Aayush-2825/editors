"use client";

/**
 * A published canvas as a client or a guest reads it: cards counted from 0, to look at only.
 * Nothing of the studio's is imported here, and no id of the board comes this far.
 */
import * as React from "react";
import { CanvasView } from "@/components/canvas/canvas-view";
import type { CanvasItem, CanvasItemView } from "@/components/canvas/types";
import type { OutsideCanvas } from "@/lib/canvas-wire";

const idOf = (ordinal: number) => `card-${ordinal}`;

function viewOf({ view }: OutsideCanvas["items"][number]): CanvasItemView | null {
  if (!view) return null;
  if ("name" in view) return { title: view.name, state: null, posterUrl: view.posterUrl, version: view.versionNumber, playable: true };
  if ("text" in view) return { title: view.text.split("\n")[0]!.slice(0, 60) || "Script", state: null, text: view.text, playable: false };
  return { title: `Frame ${view.shotNumber ?? ""}${view.caption ? `: ${view.caption}` : ""}`, state: null, posterUrl: view.imageUrl, playable: false };
}

export interface OutsideCanvasViewProps {
  canvas: OutsideCanvas;
  /** Where a video of the publication is played from. */
  playUrl: (versionId: string) => string;
  onOpen?: (ordinal: number) => void;
}

export function OutsideCanvasView({ canvas, playUrl, onOpen }: OutsideCanvasViewProps) {
  const items = React.useMemo(
    (): CanvasItem[] => canvas.items.map((item) => ({ id: idOf(item.ordinal), kind: item.kind, x: item.x, y: item.y, width: item.width, height: item.height, view: viewOf(item) })),
    [canvas],
  );
  const edges = React.useMemo(() => canvas.edges.map(({ from, to, style }) => ({ id: `${from} ${to}`, from: idOf(from), to: idOf(to), style })), [canvas]);

  if (items.length === 0) return <p className="text-body-sm text-fg-muted">There is nothing to see here at the moment.</p>;
  return (
    <div className="flex min-w-0 flex-col border-y border-subtle" style={{ height: "70dvh", minHeight: 420 }}>
      <CanvasView
        items={items}
        edges={edges}
        onOpen={onOpen && ((id) => onOpen(Number(id.slice("card-".length))))}
        requestPlayback={async (id) => {
          const view = canvas.items.find((item) => idOf(item.ordinal) === id)?.view;
          if (!view || !("name" in view)) throw new Error("Nothing to play.");
          return playUrl(view.versionId);
        }}
      />
    </div>
  );
}
