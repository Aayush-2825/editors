"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Spinner } from "@/components/ui/spinner";

/** Asked for on the click and never before: the address of what an item plays. */
export type RequestPlayback = (itemId: string) => Promise<string>;

interface Playing {
  /** Which click it was: an answer to an earlier one comes too late. */
  click: number;
  id: string;
  title: string;
  phase: "loading" | "ready" | "failed";
  src: string | null;
}

interface Player {
  activeId: string | null;
  play: (item: { id: string; title: string }) => void;
  stop: () => void;
  setSlot: (node: HTMLElement | null) => void;
}

const PlayerContext = React.createContext<Player | null>(null);

export function usePlayer(): Player {
  const player = React.useContext(PlayerContext);
  if (!player) throw new Error("usePlayer needs a PlayerProvider");
  return player;
}

/**
 * The one player of a board and its list (CANVAS-MODE-PLAN section 8). It stands above them
 * and renders into the `PlayerSlot` of the item that plays, so there cannot be two.
 */
export function PlayerProvider({ requestPlayback, children }: { requestPlayback: RequestPlayback; children: React.ReactNode }) {
  const [playing, setPlaying] = React.useState<Playing | null>(null);
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const clicks = React.useRef(0);

  // The card left the screen, and its slot with it. It must not play when it comes back.
  const [lastSlot, setLastSlot] = React.useState(slot);
  if (slot !== lastSlot) {
    setLastSlot(slot);
    if (!slot) setPlaying(null);
  }

  const stop = React.useCallback(() => setPlaying(null), []);
  const play = React.useCallback(
    ({ id, title }: { id: string; title: string }) => {
      const click = ++clicks.current;
      const answer = (phase: Playing["phase"], src: string | null) =>
        setPlaying((now) => (now?.click === click ? { ...now, phase, src } : now));
      setPlaying({ click, id, title, phase: "loading", src: null });
      requestPlayback(id).then(
        (src) => answer("ready", src),
        () => answer("failed", null),
      );
    },
    [requestPlayback],
  );

  const activeId = playing?.id ?? null;
  const player = React.useMemo(() => ({ activeId, play, stop, setSlot }), [activeId, play, stop]);
  return (
    <PlayerContext.Provider value={player}>
      {children}
      {playing && slot ? createPortal(<Screen key={playing.click} playing={playing} onFail={() => setPlaying({ ...playing, phase: "failed" })} />, slot) : null}
    </PlayerContext.Provider>
  );
}

/** Where the video goes: rendered by the item that is `activeId`, over its picture. */
export function PlayerSlot() {
  const { setSlot } = usePlayer();
  // `nodrag`, `nopan` and `nowheel` are read by the board: here the pointer is the player's.
  return <div ref={setSlot} className="nodrag nopan nowheel absolute inset-0 bg-media-stage" />;
}

function Screen({ playing, onFail }: { playing: Playing; onFail: () => void }) {
  if (playing.phase === "ready" && playing.src) return <Video src={playing.src} title={playing.title} onFail={onFail} />;
  return (
    <p role="status" className="flex size-full items-center justify-center gap-2 px-2 text-center text-body-sm text-fg-primary">
      {playing.phase === "failed" ? (
        "This video could not be played."
      ) : (
        <>
          <Spinner /> Loading
        </>
      )}
    </p>
  );
}

function Video({ src, title, onFail }: { src: string; title: string; onFail: () => void }) {
  const ref = React.useRef<HTMLVideoElement>(null);
  React.useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.src = src;
    // Refused by the browser: its own controls are there to start it.
    video.play().catch(() => {});
    return () => {
      // Lets go of the file and the decoder, which taking it off the page alone does not.
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [src]);
  return <video ref={ref} aria-label={`Player: ${title}`} controls playsInline onError={onFail} className="size-full" />;
}
