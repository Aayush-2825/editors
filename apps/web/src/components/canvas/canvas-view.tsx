"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { Button, Toolbar, ToolbarItem } from "@/components/ui";
import { useMinWidth } from "@/lib/use-min-width";
import type { CanvasBoardProps } from "./canvas-board";
import { CanvasList } from "./canvas-list";
import { PlayerProvider, type RequestPlayback } from "./player";

/** With its library, only where a board is shown and never on the server. */
const CanvasBoard = dynamic(() => import("./canvas-board"), {
  ssr: false,
  loading: () => <p className="p-4 text-body-sm text-fg-secondary">Loading the canvas</p>,
});

export interface CanvasViewProps extends CanvasBoardProps {
  requestPlayback: RequestPlayback;
}

/**
 * The items of a project as a board or as a list, with one player for both. Below 768px the
 * list comes first, and the board is only to look at (CANVAS-MODE-PLAN section 12).
 */
export function CanvasView({ items, edges, onMove, onRemove, onConnect, onDropAt, onOpen, requestPlayback, tools, ...board }: CanvasViewProps) {
  const isWide = useMinWidth(768);
  const [choice, setChoice] = React.useState<"board" | "list" | null>(null);
  const view = choice ?? (isWide ? "board" : "list");
  // The two views have a switch each: the one that comes takes the focus of the one that went.
  const isSwitching = React.useRef(false);
  const takeFocus = React.useCallback((node: HTMLButtonElement | null) => {
    if (!node || !isSwitching.current) return;
    isSwitching.current = false;
    if (document.activeElement === document.body) node.focus();
  }, []);
  const change = (
    <ToolbarItem>
      <Button
        ref={takeFocus}
        flat
        variant="ghost"
        onClick={() => {
          isSwitching.current = true;
          setChoice(view === "board" ? "list" : "board");
        }}
        className="min-h-11 min-w-11"
      >
        {view === "board" ? "Show as list" : "Show as board"}
      </Button>
    </ToolbarItem>
  );
  return (
    <PlayerProvider requestPlayback={requestPlayback}>
      {view === "board" ? (
        <CanvasBoard
          {...board}
          items={items}
          edges={edges}
          onOpen={onOpen}
          // Below 768px the board is only to look at.
          onMove={isWide ? onMove : undefined}
          onRemove={isWide ? onRemove : undefined}
          onConnect={isWide ? onConnect : undefined}
          onDropAt={isWide ? onDropAt : undefined}
          tools={
            <>
              {tools}
              {change}
            </>
          }
        />
      ) : (
        <>
          <Toolbar aria-label="Canvas" className="border-b border-subtle px-4 py-1">
            {tools}
            {change}
          </Toolbar>
          <CanvasList items={items} edges={edges} onOpen={onOpen} />
        </>
      )}
    </PlayerProvider>
  );
}
