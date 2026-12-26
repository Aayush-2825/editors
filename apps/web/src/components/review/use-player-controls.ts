"use client";

/** Sound, captions and the full screen of a video whose controls are our own. */
import * as React from "react";

// The element is the browser's, not React state, though state is how it arrives.
const setMuted = (video: HTMLVideoElement, muted: boolean) => {
  video.muted = muted;
  if (!muted && video.volume === 0) video.volume = 1;
};

export function useMuted(video: HTMLVideoElement | null) {
  const subscribe = React.useCallback(
    (notify: () => void) => {
      video?.addEventListener("volumechange", notify);
      return () => video?.removeEventListener("volumechange", notify);
    },
    [video],
  );
  const isMuted = React.useSyncExternalStore(
    subscribe,
    () => video !== null && (video.muted || video.volume === 0),
    () => false,
  );
  return { isMuted, toggleMuted: () => video && setMuted(video, !isMuted) };
}

const captionsOf = (video: HTMLVideoElement | null) =>
  [...(video?.textTracks ?? [])].filter(({ kind }) => kind === "captions" || kind === "subtitles");

/**
 * The captions that the video really has: from a `<track>`, or from the playlist once it is
 * read. `captions` is null without any, and there is nothing to turn on then.
 */
export function useCaptions(video: HTMLVideoElement | null) {
  const subscribe = React.useCallback(
    (notify: () => void) => {
      const tracks = video?.textTracks;
      const events = ["addtrack", "removetrack", "change"];
      events.forEach((event) => tracks?.addEventListener?.(event, notify));
      return () => events.forEach((event) => tracks?.removeEventListener?.(event, notify));
    },
    [video],
  );
  const captions = React.useSyncExternalStore<"on" | "off" | null>(
    subscribe,
    () => {
      const tracks = captionsOf(video);
      return tracks.length === 0 ? null : tracks.some(({ mode }) => mode === "showing") ? "on" : "off";
    },
    () => null,
  );
  const toggleCaptions = () => {
    const tracks = captionsOf(video);
    tracks.forEach((track, index) => {
      track.mode = captions === "off" && index === 0 ? "showing" : "disabled";
    });
  };
  return { captions, toggleCaptions };
}

/** An iPhone has a full screen for the video alone, and no other. */
type AppleVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

const onFullscreen = (notify: () => void) => {
  document.addEventListener("fullscreenchange", notify);
  return () => document.removeEventListener("fullscreenchange", notify);
};

/** The full screen of `target`, which has the controls in it. `toggleFullscreen` is undefined where there is none. */
export function useFullscreen(target: React.RefObject<HTMLElement | null>, video: HTMLVideoElement | null) {
  const isFull = React.useSyncExternalStore(
    onFullscreen,
    () => document.fullscreenElement !== null && document.fullscreenElement === target.current,
    () => false,
  );
  const onlyVideo = video !== null && !document.fullscreenEnabled ? (video as AppleVideo).webkitEnterFullscreen : undefined;
  const isOffered = video !== null && (document.fullscreenEnabled || onlyVideo !== undefined);
  // Refused only when the browser has just been asked for something else.
  const leaveFullscreen = () => (document.fullscreenElement ? document.exitFullscreen().catch(() => undefined) : Promise.resolve());
  const toggleFullscreen = () => {
    if (isFull) return void leaveFullscreen();
    if (onlyVideo) return onlyVideo.call(video);
    void target.current?.requestFullscreen().catch(() => undefined);
  };
  return { isFull, toggleFullscreen: isOffered ? toggleFullscreen : undefined, leaveFullscreen };
}
