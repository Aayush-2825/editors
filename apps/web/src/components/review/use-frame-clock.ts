"use client";

/**
 * The player's clock, in frames. A preview's first frame need not be at time 0,
 * so the `mediaTime` of the first presented frame is measured on every playback
 * and applied to each reading and each seek. No seek is made before it is known:
 * the first presented frame must be the file's first.
 */
import * as React from "react";
import {
  clampFrame,
  frameFromCurrentTime,
  frameFromMediaTime,
  seekTimeForFrame,
  type FrameRate,
} from "@repo/shared";

export interface FrameClockInput {
  readonly video: HTMLVideoElement | null;
  /** Null until the version has been probed. */
  readonly rate: FrameRate | null;
  readonly durationFrames: number | null;
  /** Changes with the media, so the offset is measured again. */
  readonly sourceKey: string;
}

type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: HTMLVideoElement["requestVideoFrameCallback"];
};

export function useFrameClock({ video, rate, durationFrames, sourceKey }: FrameClockInput) {
  const [position, setPosition] = React.useState({ sourceKey, frame: 0 });
  const [playing, setPlaying] = React.useState(false);
  const media = React.useRef<{ video: HTMLVideoElement | null; sourceKey: string; offset: number | null }>({
    video: null,
    sourceKey,
    offset: null,
  });
  const pending = React.useRef<{ sourceKey: string; frame: number } | null>(null);
  const num = rate?.num;
  const den = rate?.den;

  React.useEffect(() => {
    if (!video || !num || !den) return;
    const fps = { num, den };
    const state = media.current;
    if (state.video !== video || state.sourceKey !== sourceKey) {
      Object.assign(state, { video, sourceKey, offset: null });
    }
    const show = (frame: number) => setPosition({ sourceKey, frame: clampFrame(frame, durationFrames) });
    /** The offset is known: make the seek that was waiting for it. */
    const calibrate = (offset: number) => {
      state.offset = offset;
      const waiting = pending.current;
      pending.current = null;
      if (waiting?.sourceKey === sourceKey) video.currentTime = seekTimeForFrame(waiting.frame, fps, offset);
      return waiting?.sourceKey === sourceKey;
    };

    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("ended", onPause);
    const stopListening = () => {
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("ended", onPause);
    };

    const frames = video as FrameCallbackVideo;
    if (!frames.requestVideoFrameCallback) {
      if (state.offset === null) calibrate(0);
      const onTime = () => show(frameFromCurrentTime(video.currentTime, fps, state.offset ?? 0));
      video.addEventListener("timeupdate", onTime);
      video.addEventListener("seeked", onTime);
      return () => {
        stopListening();
        video.removeEventListener("timeupdate", onTime);
        video.removeEventListener("seeked", onTime);
      };
    }

    let handle = 0;
    const onFrame: VideoFrameRequestCallback = (_now, { mediaTime }) => {
      // A frame that answers a waiting seek is not presented yet.
      if (state.offset !== null || !calibrate(mediaTime)) {
        show(frameFromMediaTime(mediaTime, fps, state.offset!));
      }
      handle = frames.requestVideoFrameCallback!(onFrame);
    };
    handle = frames.requestVideoFrameCallback(onFrame);
    return () => {
      stopListening();
      video.cancelVideoFrameCallback(handle);
    };
  }, [video, num, den, durationFrames, sourceKey]);

  const frame = position.sourceKey === sourceKey ? position.frame : 0;

  const seekToFrame = React.useCallback(
    (target: number) => {
      if (!num || !den) return;
      const next = clampFrame(target, durationFrames);
      setPosition({ sourceKey, frame: next });
      video?.pause();
      const state = media.current;
      if (video && state.video === video && state.sourceKey === sourceKey && state.offset !== null) {
        video.currentTime = seekTimeForFrame(next, { num, den }, state.offset);
      } else {
        pending.current = { sourceKey, frame: next };
      }
    },
    [video, num, den, durationFrames, sourceKey],
  );

  const togglePlay = React.useCallback(() => {
    if (!video) return;
    if (video.paused) void video.play();
    else video.pause();
  }, [video]);

  const pause = React.useCallback(() => video?.pause(), [video]);

  return { frame, playing, seekToFrame, togglePlay, pause };
}
