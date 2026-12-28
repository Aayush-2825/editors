"use client";

import * as React from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { secondsText } from "@/lib/storyboard-frames";
import type { FrameImage } from "@/lib/storyboard-wire";
import { FramePicture } from "./frame-picture";

export interface GridFrame {
  id: string;
  shotNumber: string;
  caption: string;
  durationMs: number | null;
  image: FrameImage | null;
}

export interface FrameGridProps {
  frames: readonly GridFrame[];
  ratio: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Absent: the frames are only to be read. */
  onMove?: (id: string, to: number) => void;
}

export const frameName = (frame: Pick<GridFrame, "shotNumber" | "caption">, at: number) =>
  `Frame ${at + 1}${frame.shotNumber ? `, shot ${frame.shotNumber}` : ""}${frame.caption ? `: ${frame.caption.slice(0, 80)}` : ""}`;

/** Pictures in order. Drag, or Alt and an arrow, or the two buttons of the selected one, moves a frame. */
export function FrameGrid({ frames, ratio, selectedId, onSelect, onMove }: FrameGridProps) {
  const [dragged, setDragged] = React.useState<string | null>(null);
  return (
    <ol aria-label="Frames" className="grid grid-cols-2 gap-x-4 gap-y-6 md:grid-cols-3 xl:grid-cols-4">
      {frames.map((frame, at) => (
        <li
          key={frame.id}
          draggable={Boolean(onMove)}
          onDragStart={(event) => {
            setDragged(frame.id);
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", frame.id);
          }}
          onDragEnd={() => setDragged(null)}
          onDragOver={(event) => {
            if (dragged) event.preventDefault();
          }}
          onDrop={(event) => {
            if (!dragged) return;
            event.preventDefault();
            event.stopPropagation();
            onMove?.(dragged, at);
            setDragged(null);
          }}
          className="flex min-w-0 flex-col gap-1"
        >
          <button
            type="button"
            aria-label={frameName(frame, at)}
            aria-current={selectedId === frame.id ? "true" : undefined}
            onClick={() => onSelect(frame.id)}
            onKeyDown={(event) => {
              if (!onMove || !event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
              event.preventDefault();
              onMove(frame.id, at + (event.key === "ArrowLeft" ? -1 : 1));
            }}
            className={cn("block w-full text-left", selectedId === frame.id && "ring-2 ring-fg-strong")}
          >
            <FramePicture image={frame.image} ratio={ratio} alt="" />
          </button>
          <p className="flex items-baseline justify-between gap-2 text-caption text-fg-muted">
            <span className="truncate">{frame.shotNumber ? `Shot ${frame.shotNumber}` : `Frame ${at + 1}`}</span>
            <span>{secondsText(frame.durationMs)}</span>
          </p>
          <p className="line-clamp-2 text-body-sm text-fg-primary">{frame.caption}</p>
          {onMove && selectedId === frame.id ? (
            <div className="flex gap-1">
              <IconButton label="Move earlier" icon={<ChevronLeftIcon strokeWidth={ICON_STROKE} />} inert={at === 0} onClick={() => onMove(frame.id, at - 1)} className="min-h-11 min-w-11" />
              <IconButton
                label="Move later"
                icon={<ChevronRightIcon strokeWidth={ICON_STROKE} />}
                inert={at === frames.length - 1}
                onClick={() => onMove(frame.id, at + 1)}
                className="min-h-11 min-w-11"
              />
            </div>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
