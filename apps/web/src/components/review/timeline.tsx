import { cn } from "@/lib/cn";
import type { ReviewNote } from "./notes";

export interface TimelineProps {
  frame: number;
  lastFrame: number;
  notes: ReviewNote[];
  timecode: (frame: number) => string;
  onSeek: (frame: number) => void;
  onOpenNote: (note: ReviewNote) => void;
}

/** Scrubber with one marker per framed thread: colour is state, shape is audience. */
export function Timeline({ frame, lastFrame, notes, timecode, onSeek, onOpenNote }: TimelineProps) {
  return (
    // Both rows are 44px to the pointer and overlap; a marker lies over the scrubber, which stays free beside it.
    <div className="flex flex-col">
      <div className="relative z-10 mx-3 h-0">
        {notes
          .filter((note) => note.parentId === null && note.frame !== null)
          .sort((a, b) => a.frame! - b.frame!)
          .map((note) => (
            <button
              key={note.id}
              type="button"
              data-state={note.resolved ? "resolved" : "open"}
              data-shape={note.audience === "client" ? "circle" : "diamond"}
              aria-label={`${note.resolved ? "Resolved" : "Open"} ${
                note.audience === "client" ? "client" : "team"
              } comment by ${note.author} at ${timecode(note.frame!)}`}
              onClick={() => onOpenNote(note)}
              style={{ left: `${lastFrame ? (Math.min(note.frame!, lastFrame) / lastFrame) * 100 : 0}%` }}
              className="absolute top-0 flex size-11 -translate-x-1/2 items-end justify-center rounded-control pb-3 focus-visible:z-10"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-2.5",
                  note.audience === "client" ? "rounded-full" : "rotate-45",
                  note.resolved ? "border-2 border-fg-muted" : "bg-status-attention",
                )}
              />
            </button>
          ))}
      </div>
      <input
        type="range"
        min={0}
        max={lastFrame}
        value={Math.min(frame, lastFrame)}
        onChange={(event) => onSeek(Number(event.target.value))}
        aria-label="Timeline scrub"
        aria-valuetext={timecode(frame)}
        className="mx-3 mt-7 h-11 cursor-pointer accent-fg-strong"
      />
    </div>
  );
}
