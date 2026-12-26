"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { CaptionTracks, type CaptionTrack } from "./captions";
import { usePlaybackSource } from "./use-playback-source";

export interface ReviewPlayerProps {
  src: string;
  onVideo: (video: HTMLVideoElement | null) => void;
  onToggle: () => void;
  captions?: readonly CaptionTrack[];
}

/**
 * The stage: the preview, letterboxed on `--media-stage`, short enough that the
 * controls stay on screen (`review-stage` in theme.css). No poster: the first
 * presented frame calibrates the clock.
 */
export function ReviewPlayer({ src, onVideo, onToggle, captions }: ReviewPlayerProps) {
  const [video, setVideo] = React.useState<HTMLVideoElement | null>(null);
  const attach = React.useCallback(
    (node: HTMLVideoElement | null) => {
      setVideo(node);
      onVideo(node);
    },
    [onVideo],
  );
  const { failed, reload } = usePlaybackSource(video, src);
  const stage = React.useRef<HTMLDivElement>(null);

  return (
    <div ref={stage} role="group" aria-label="Video player" tabIndex={-1} className="flex w-full justify-center bg-media-stage">
      {/* Hidden rather than removed: it holds the time to go on from. */}
      <video
        ref={attach}
        aria-label="Review video"
        preload="auto"
        playsInline
        onClick={onToggle}
        className={cn("review-stage object-contain", failed && "hidden")}
      >
        <CaptionTracks tracks={captions} />
      </video>
      {failed ? (
        <div
          role="alert"
          className="review-stage flex flex-col items-center justify-center gap-3 text-body text-fg-secondary"
        >
          <p>The video stopped loading.</p>
          <Button
            flat
            className="min-h-11"
            onClick={() => {
              // The button is about to go, and would take the keyboard's place with it.
              stage.current?.focus();
              reload();
            }}
          >
            Reload video
          </Button>
        </div>
      ) : null}
    </div>
  );
}
