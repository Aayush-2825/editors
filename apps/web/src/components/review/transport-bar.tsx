import type * as React from "react";
import {
  CaptionsIcon,
  MaximizeIcon,
  MinimizeIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { ICON_STROKE } from "@/lib/icon-stroke";

export interface TransportBarProps {
  playing: boolean;
  timecode: string;
  duration: string;
  onToggle: () => void;
  onStep: (direction: 1 | -1) => void;
  muted: boolean;
  onToggleMuted: () => void;
  /** Null while the video has none, and then there is no button for them. */
  captions: "on" | "off" | null;
  onToggleCaptions: () => void;
  fullscreen: boolean;
  /** Left out where the browser has no full screen. */
  onToggleFullscreen?: () => void;
  /** At the end: what is about the controls themselves. */
  trailing?: React.ReactNode;
  /** Where drawing tools go when they exist (Phase 5.5). Empty for now. */
  annotationControls?: React.ReactNode;
}

export function TransportBar({
  playing,
  timecode,
  duration,
  onToggle,
  onStep,
  muted,
  onToggleMuted,
  captions,
  onToggleCaptions,
  fullscreen,
  onToggleFullscreen,
  trailing,
  annotationControls,
}: TransportBarProps) {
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
      <div className="flex items-center gap-1.5">
        <IconButton
          label={muted ? "Unmute" : "Mute"}
          icon={muted ? <VolumeXIcon strokeWidth={ICON_STROKE} /> : <Volume2Icon strokeWidth={ICON_STROKE} />}
          onClick={onToggleMuted}
        />
        {captions === null ? null : (
          <IconButton
            label="Captions"
            aria-pressed={captions === "on"}
            className="aria-pressed:bg-selected aria-pressed:text-fg-strong"
            icon={<CaptionsIcon strokeWidth={ICON_STROKE} />}
            onClick={onToggleCaptions}
          />
        )}
        {onToggleFullscreen ? (
          <IconButton
            label={fullscreen ? "Exit full screen" : "Full screen"}
            icon={fullscreen ? <MinimizeIcon strokeWidth={ICON_STROKE} /> : <MaximizeIcon strokeWidth={ICON_STROKE} />}
            onClick={onToggleFullscreen}
          />
        ) : null}
        {trailing}
      </div>
    </div>
  );
}
