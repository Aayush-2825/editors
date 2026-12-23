import type * as React from "react";
import { PauseIcon, PlayIcon, SkipBackIcon, SkipForwardIcon } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { ICON_STROKE } from "@/lib/icon-stroke";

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
        <IconButton label="Previous frame" icon={<SkipBackIcon strokeWidth={ICON_STROKE} />} onClick={() => onStep(-1)} />
        <IconButton
          label={playing ? "Pause" : "Play"}
          icon={playing ? <PauseIcon strokeWidth={ICON_STROKE} /> : <PlayIcon strokeWidth={ICON_STROKE} />}
          onClick={onToggle}
        />
        <IconButton label="Next frame" icon={<SkipForwardIcon strokeWidth={ICON_STROKE} />} onClick={() => onStep(1)} />
        <span className="ml-2 font-mono text-mono text-fg-primary tabular-nums">{timecode}</span>
        <span className="font-mono text-mono text-fg-muted tabular-nums">/ {duration}</span>
      </div>
      {annotationControls}
    </div>
  );
}
