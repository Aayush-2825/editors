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
  proxyRate,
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

const REVERSE_TICK_MS = 100;

// The element is the browser's, not React state, though state is how it arrives.
const moveMedia = (video: HTMLVideoElement, time: number) => {
  video.currentTime = time;
};
const setSpeed = (video: HTMLVideoElement, speed: number) => {
  video.playbackRate = speed;
};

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
      if (waiting?.sourceKey === sourceKey) moveMedia(video, seekTimeForFrame(waiting.frame, fps, offset));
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
  /** The latest frame, readable between two keystrokes of the same render. */
  const at = React.useRef(frame);
  React.useEffect(() => {
    at.current = frame;
  }, [frame]);

  const moveTo = React.useCallback(
    (target: number) => {
      if (!num || !den) return;
      const next = clampFrame(target, durationFrames);
      setPosition({ sourceKey, frame: next });
      at.current = next;
      video?.pause();
      const state = media.current;
      if (video && state.video === video && state.sourceKey === sourceKey && state.offset !== null) {
        moveMedia(video, seekTimeForFrame(next, { num, den }, state.offset));
      } else {
        pending.current = { sourceKey, frame: next };
      }
    },
    [video, num, den, durationFrames, sourceKey],
  );

  /** J plays backwards by seeking: no browser plays a video in reverse. */
  const reverse = React.useRef<{ timer: ReturnType<typeof setInterval>; speed: number } | null>(null);
  const [reversing, setReversing] = React.useState(false);

  const endReverse = React.useCallback(() => {
    if (!reverse.current) return;
    clearInterval(reverse.current.timer);
    reverse.current = null;
    setReversing(false);
  }, []);
  React.useEffect(() => endReverse, [endReverse, video, sourceKey]);

  const stop = React.useCallback(() => {
    endReverse();
    if (!video) return;
    setSpeed(video, 1);
    video.pause();
  }, [endReverse, video]);

  const seekToFrame = React.useCallback(
    (target: number) => {
      endReverse();
      moveTo(target);
    },
    [endReverse, moveTo],
  );

  const togglePlay = React.useCallback(() => {
    if (!video) return;
    if (reverse.current || !video.paused) return stop();
    setSpeed(video, 1);
    void video.play();
  }, [video, stop]);

  /** One frame of the preview, which plays at half the rate of a fast source. */
  const step = React.useCallback(
    (direction: 1 | -1) => {
      if (!num || !den) return;
      const preview = proxyRate({ num, den });
      seekToFrame(at.current + direction * Math.round((num * preview.den) / (den * preview.num)));
    },
    [num, den, seekToFrame],
  );

  const seekBy = React.useCallback(
    (seconds: number) => {
      if (num && den) seekToFrame(at.current + Math.round((seconds * num) / den));
    },
    [num, den, seekToFrame],
  );

  const shuttle = React.useCallback(
    (direction: 1 | -1) => {
      if (!video || !num || !den) return;
      if (direction === 1) {
        const faster = !reverse.current && !video.paused;
        endReverse();
        setSpeed(video, faster ? Math.min(video.playbackRate * 2, 4) : 1);
        if (!faster) void video.play();
        return;
      }
      const speed = reverse.current ? Math.min(reverse.current.speed * 2, 4) : 1;
      stop();
      endReverse();
      let from = at.current;
      const timer = setInterval(() => {
        from -= (num / den) * speed * (REVERSE_TICK_MS / 1000);
        moveTo(Math.round(from));
        if (from <= 0) endReverse();
      }, REVERSE_TICK_MS);
      reverse.current = { timer, speed };
      setReversing(true);
    },
    [video, num, den, moveTo, stop, endReverse],
  );

  return { frame, playing: playing || reversing, seekToFrame, togglePlay, step, seekBy, shuttle, stop, pause: stop };
}
