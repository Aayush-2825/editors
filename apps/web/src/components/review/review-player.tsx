"use client";

import * as React from "react";
import Hls from "hls.js";

export interface ReviewPlayerProps {
  src: string;
  onVideo: (video: HTMLVideoElement | null) => void;
  onToggle: () => void;
}

const setSource = (video: HTMLVideoElement, src: string) => {
  video.src = src;
};

/**
 * The stage: the preview, letterboxed on `--media-stage`, short enough that the
 * controls stay on screen (DESIGN_SYSTEM 6.4). No poster: the first presented
 * frame calibrates the clock.
 */
export function ReviewPlayer({ src, onVideo, onToggle }: ReviewPlayerProps) {
  const [video, setVideo] = React.useState<HTMLVideoElement | null>(null);
  const attach = React.useCallback(
    (node: HTMLVideoElement | null) => {
      setVideo(node);
      onVideo(node);
    },
    [onVideo],
  );

  React.useEffect(() => {
    if (!video) return;
    if (Hls.isSupported()) {
      const hls = new Hls({
        xhrSetup: (xhr, url) => {
          xhr.withCredentials = url.includes("/api/v1/");
        },
      });
      hls.loadSource(src);
      hls.attachMedia(video);
      return () => hls.destroy();
    }
    if (video.canPlayType("application/vnd.apple.mpegurl")) setSource(video, src);
    return undefined;
  }, [video, src]);

  return (
    <div className="flex w-full justify-center rounded-well bg-media-stage">
      <video
        ref={attach}
        preload="auto"
        playsInline
        onClick={onToggle}
        style={{ maxHeight: "calc(100dvh - 204px)" }}
        className="aspect-video w-full object-contain"
      />
    </div>
  );
}
