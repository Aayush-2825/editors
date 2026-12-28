"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { usePlaybackSource } from "@/components/review/use-playback-source";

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
  // React takes the keys of the player here and not to the board or the list, whose page it is on.
  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    focusHolder(event.currentTarget);
    stop();
  };

  const player = React.useMemo(() => ({ activeId, play, stop, setSlot }), [activeId, play, stop]);
  return (
    <PlayerContext.Provider value={player}>
      {children}
      {playing && slot
        ? createPortal(
            <div key={playing.click} data-player="" onKeyDown={onKeyDown} className="size-full">
              <Screen playing={playing} onFail={() => setPlaying({ ...playing, phase: "failed" })} onRetry={(button) => { focusHolder(button); play(playing); }} />
            </div>,
            slot,
          )
        : null}
    </PlayerContext.Provider>
  );
}

/** What the player is about to take off the page has the focus: the item gets it, or the button of its row. */
function focusHolder(inside: HTMLElement) {
  const holder = inside.closest<HTMLElement>("[data-id]") ?? inside.closest("tr")?.querySelector<HTMLElement>("button:not([data-player] *)");
  holder?.focus({ preventScroll: true });
}

/** Where the video goes: rendered by the item that is `activeId`, over its picture. */
export function PlayerSlot() {
  const { setSlot } = usePlayer();
  // `nodrag`, `nopan` and `nowheel` are read by the board: here the pointer is the player's.
  return <div ref={setSlot} className="nodrag nopan nowheel absolute inset-0 bg-media-stage" />;
}

function Screen({ playing, onFail, onRetry }: { playing: Playing; onFail: () => void; onRetry: (button: HTMLElement) => void }) {
  if (playing.phase === "ready" && playing.src) return <Video src={playing.src} title={playing.title} onFail={onFail} />;
  const isFailed = playing.phase === "failed";
  return (
    <div className="flex size-full flex-col items-center justify-center gap-1 px-2 text-center text-body-sm text-fg-primary">
      <p role="status" className="flex items-center gap-2">
        {isFailed ? (
          "This video could not be played."
        ) : (
          <>
            <Spinner /> Loading
          </>
        )}
      </p>
      {isFailed ? (
        <Button flat variant="secondary" onClick={(event) => onRetry(event.currentTarget)} className="min-h-11 min-w-11">
          Try again
        </Button>
      ) : null}
    </div>
  );
}

function Video(props: { src: string; title: string; onFail: () => void }) {
  // A playlist needs hls.js, and renews its own links; any other address is the browser's to play.
  return props.src.split("?")[0]!.endsWith(".m3u8") ? <Playlist {...props} /> : <Plain {...props} />;
}

function Playlist({ src, title, onFail }: { src: string; title: string; onFail: () => void }) {
  const [video, setVideo] = React.useState<HTMLVideoElement | null>(null);
  const { failed } = usePlaybackSource(video, src);
  const told = React.useRef(onFail);
  React.useEffect(() => {
    told.current = onFail;
  });
  React.useEffect(() => {
    if (failed) told.current();
  }, [failed]);
  // The click that asked for it is long past by now, so the start may be refused: the controls are there.
  React.useEffect(() => {
    if (!video) return;
    const start = () => void video.play().catch(() => undefined);
    video.addEventListener("loadedmetadata", start, { once: true });
    return () => video.removeEventListener("loadedmetadata", start);
  }, [video]);
  return <video ref={setVideo} aria-label={`Player: ${title}`} controls playsInline className="size-full" />;
}

function Plain({ src, title, onFail }: { src: string; title: string; onFail: () => void }) {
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
