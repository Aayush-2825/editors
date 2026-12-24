"use client";

/**
 * Loads a review video, and loads it again when its links have expired. `src` is a playlist
 * the API signs afresh each time it is read, but the fragments it lists are good for a quarter
 * of an hour, and nothing reads a finished video's playlist twice. So the same `src` is loaded
 * again at the same time: whoever is watching never leaves the address they were given.
 */
import * as React from "react";
import Hls from "hls.js";

/** Before each of the loads that may follow a failure. After the last, the viewer is asked. */
const RETRY_DELAYS_MS = [0, 1_000, 4_000];
/** A source that failed after this long was a good one; one that fails sooner may never be. */
const SERVED_MS = 30_000;
/** Safely less than the links last. */
const LONG_PAUSE_MS = 10 * 60_000;

const REFUSED = [401, 403, 410];

// The element is the browser's, not React state, though state is how it arrives.
const setSource = (video: HTMLVideoElement, src: string) => {
  video.src = src;
};
const setTime = (video: HTMLVideoElement, time: number) => {
  video.currentTime = time;
};
/** A new source stops the video and resets its speed. */
const playOn = (video: HTMLVideoElement, speed: number) => {
  video.playbackRate = speed;
  // Refused only when another load or a pause has overtaken it.
  void video.play().catch(() => undefined);
};

export function usePlaybackSource(video: HTMLVideoElement | null, src: string) {
  const [failed, setFailed] = React.useState(false);
  const restart = React.useRef<() => void>(undefined);

  React.useEffect(() => {
    if (!video) return;
    const hls = Hls.isSupported()
      ? new Hls({
          xhrSetup: (xhr, url) => {
            xhr.withCredentials = url.includes("/api/v1/");
          },
        })
      : null;
    if (!hls && !video.canPlayType("application/vnd.apple.mpegurl")) return;

    const listening = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    let loadedAt = 0;
    let hasServed = false;
    /** When each fragment still awaited was first asked for: hls.js can take minutes to give up on one. */
    const asked = new Map<number | string, number>();
    /** The last fragment to fail, until it loads: a paused viewer can be minutes away from a broken one. */
    let failedSn: number | string | undefined;
    let hasFailed = false;
    /** Where a new source has yet to be taken to: the element itself is back at 0. */
    let resumeAt = 0;
    let resumes = false;
    let idleSince: number | null = null;

    const load = () => {
      clearTimeout(timer);
      timer = undefined;
      const isPlaying = resumes || !video.paused;
      const speed = video.playbackRate;
      resumeAt = video.currentTime || resumeAt;
      resumes = false;
      hasServed = false;
      asked.clear();
      loadedAt = Date.now();
      idleSince = isPlaying ? null : loadedAt;
      if (hls) {
        hls.config.startPosition = resumeAt || -1;
        hls.loadSource(src);
      } else {
        setSource(video, src);
      }
      if (isPlaying) playOn(video, speed);
    };

    const onFailure = (since = Date.now(), sn?: number | string) => {
      // One failure is often told several times: by the picture, the sound and each quality.
      if (timer !== undefined || hasFailed) return;
      if (hasServed && since - loadedAt > SERVED_MS && (sn === undefined || sn !== failedSn)) retries = 0;
      failedSn = sn ?? failedSn;
      hls?.stopLoad();
      if (retries < RETRY_DELAYS_MS.length) {
        timer = setTimeout(load, RETRY_DELAYS_MS[retries++]);
        return;
      }
      hasFailed = true;
      resumes = !video.paused;
      video.pause();
      setFailed(true);
    };

    restart.current = () => {
      hasFailed = false;
      failedSn = undefined;
      retries = 0;
      setFailed(false);
      load();
    };

    const listen = (type: string, listener: () => void) =>
      video.addEventListener(type, listener, { signal: listening.signal });
    listen("pause", () => {
      idleSince = Date.now();
    });
    listen("play", () => {
      const isStale = idleSince !== null && Date.now() - idleSince > LONG_PAUSE_MS;
      idleSince = null;
      if (hasFailed) restart.current?.();
      else if (isStale) load();
    });
    // The element is where it should be, or where the viewer has moved it.
    listen("seeking", () => {
      resumeAt = 0;
    });

    if (hls) {
      hls.on(Hls.Events.FRAG_LOADING, (_event, { frag }) => {
        if (!asked.has(frag.sn)) asked.set(frag.sn, Date.now());
      });
      hls.on(Hls.Events.FRAG_BUFFERED, (_event, { frag }) => {
        hasServed = true;
        asked.delete(frag.sn);
        if (frag.sn === failedSn) failedSn = undefined;
      });
      hls.on(Hls.Events.ERROR, (_event, { type, details, fatal, frag, response }) => {
        if (type !== Hls.ErrorTypes.NETWORK_ERROR) return;
        const code = response?.code;
        const isRefused = code !== undefined && REFUSED.includes(code);
        // Not left to hls.js, which would go through the other qualities first.
        if (fatal || (isRefused && details === Hls.ErrorDetails.FRAG_LOAD_ERROR)) onFailure(frag && asked.get(frag.sn), frag?.sn);
      });
    } else {
      listen("loadeddata", () => {
        hasServed = true;
      });
      listen("loadedmetadata", () => {
        if (resumeAt) setTime(video, resumeAt);
      });
      // No status here: the likeliest reason is taken to be the one.
      listen("error", () => onFailure());
    }

    load();
    hls?.attachMedia(video);
    return () => {
      clearTimeout(timer);
      listening.abort();
      restart.current = undefined;
      hls?.destroy();
      setFailed(false);
    };
  }, [video, src]);

  return { failed, reload: React.useCallback(() => restart.current?.(), []) };
}
