import type * as React from "react";
import { PauseIcon, PlayIcon, SkipBackIcon, SkipForwardIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface TransportBarProps {
  playing: boolean;
  timecode: string;
  duration: string;
  onToggle: () => void;
  onStep: (direction: 1 | -1) => void;
  /** Where drawing tools go when they exist (Phase 5.5). Empty for now. */
  annotationControls?: React.ReactNode;
}

export function TransportBar({ playing, timecode, duration, onToggle, onStep, annotationControls }: TransportBarProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-1.5">
        <Button variant="ghost" size="icon" aria-label="Previous frame" onClick={() => onStep(-1)}>
          <SkipBackIcon aria-hidden="true" className="size-4" />
        </Button>
        <Button variant="secondary" size="icon" aria-label={playing ? "Pause" : "Play"} onClick={onToggle}>
          {playing ? (
            <PauseIcon aria-hidden="true" className="size-4" />
          ) : (
            <PlayIcon aria-hidden="true" className="size-4" />
          )}
        </Button>
        <Button variant="ghost" size="icon" aria-label="Next frame" onClick={() => onStep(1)}>
          <SkipForwardIcon aria-hidden="true" className="size-4" />
        </Button>
        <span className="ml-2 font-mono text-mono text-fg-primary tabular-nums">{timecode}</span>
        <span className="font-mono text-mono text-fg-muted tabular-nums">/ {duration}</span>
      </div>
      {annotationControls}
    </div>
  );
}
