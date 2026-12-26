"use client";

import * as React from "react";
import { TooltipProvider } from "@/components/ui";
import { CanvasView } from "../canvas-view";
import type { CanvasMove } from "../types";
import { fakeBoard, type BoardSize } from "./fake-board";
import { makeClip, makePosters } from "./fake-media";

export interface CanvasSpikeProps extends BoardSize {
  onlyVisible: boolean;
}

/** The canvas on a board that is made up in this page and kept in its memory (CANVAS-MODE-PLAN section 2). */
export function CanvasSpike({ items, posters, edges, onlyVisible }: CanvasSpikeProps) {
  const [board, setBoard] = React.useState<ReturnType<typeof fakeBoard> | null>(null);

  React.useEffect(() => {
    let isGone = false;
    let made: string[] = [];
    const drop = () => made.forEach((url) => URL.revokeObjectURL(url));
    void makePosters(Math.min(posters, items)).then((urls) => {
      made = urls;
      if (isGone) drop();
      else setBoard(fakeBoard({ items, posters: urls.length, edges }, (index) => urls[index]!));
    });
    return () => {
      isGone = true;
      drop();
    };
  }, [items, posters, edges]);

  const onMove = React.useCallback((moves: CanvasMove[]) => {
    const places = new Map(moves.map((move) => [move.id, move]));
    setBoard((now) => now && { ...now, items: now.items.map((item) => (places.has(item.id) ? { ...item, ...places.get(item.id) } : item)) });
  }, []);

  const clip = React.useRef<string | null>(null);
  React.useEffect(
    () => () => {
      if (clip.current) URL.revokeObjectURL(clip.current);
      clip.current = null;
    },
    [],
  );
  const requestPlayback = React.useCallback(async () => (clip.current ??= makeClip()), []);

  return (
    <TooltipProvider>
      <main className="flex h-dvh flex-col">
        <h1 className="px-4 pt-3 text-section text-fg-strong">Canvas spike</h1>
        {board ? (
          <CanvasView {...board} onMove={onMove} onlyVisible={onlyVisible} requestPlayback={requestPlayback} />
        ) : (
          <p className="p-4 text-body-sm text-fg-secondary">Drawing the pictures</p>
        )}
      </main>
    </TooltipProvider>
  );
}
