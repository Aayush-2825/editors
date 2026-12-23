import * as React from "react";
import { cn } from "@/lib/cn";
import { formatTimecode } from "./timecode";

export type GlyphShape = "client" | "folder" | "project" | "file";

/** Each on a 88 by 64 field, so that they stand on one line in a grid. The darker part is behind. */
const SHAPES: Record<GlyphShape, { back?: string; front: string; lines?: string }> = {
  client: {
    back: "M31 16V7a4 4 0 0 1 4-4h18a4 4 0 0 1 4 4v9",
    front: "M6 16h76a4 4 0 0 1 4 4v37a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V20a4 4 0 0 1 4-4Z",
    lines: "M2 35h35M51 35h35M37 31h14v9H37Z",
  },
  folder: {
    back: "M2 30V7a4 4 0 0 1 4-4h21a4 4 0 0 1 3 1.4L35 10h47a4 4 0 0 1 4 4v16Z",
    front: "M6 20h76a4 4 0 0 1 4 4v33a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V24a4 4 0 0 1 4-4Z",
  },
  project: {
    back: "M6 3h76a4 4 0 0 1 4 4v13H2V7a4 4 0 0 1 4-4Z",
    front: "M2 20h84v37a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4Z",
    lines: "M24 3 14 20M44 3 34 20M64 3 54 20M84 3.6 74 20",
  },
  file: {
    front: "M22 3h29l15 15v39a4 4 0 0 1-4 4H22a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4Z",
    lines: "M51 3v11a4 4 0 0 0 4 4h11",
  },
};

export interface MediaGlyphProps {
  shape: GlyphShape;
  /** What kind of file, on the page: a lucide icon with `strokeWidth={ICON_STROKE}`. */
  icon?: React.ReactNode;
  /** One or two words: what is in it, or why there is no picture. */
  label: string;
  /** Version display number. */
  version?: number;
  timecodeMs?: number;
}

/**
 * What stands in a grid for a thing without a picture: a drawing of it, with no box
 * around it. It is as high as a picture, so that both can share a line.
 */
export function MediaGlyph({ shape, icon, label, version, timecodeMs }: MediaGlyphProps) {
  const { back, front, lines } = SHAPES[shape];
  return (
    <div className="relative flex aspect-video w-full flex-col items-center justify-center gap-2 py-2 text-fg-muted">
      <span aria-hidden="true" className="relative flex min-h-0 max-h-24 flex-1 items-center justify-center">
        <svg
          data-glyph={shape}
          viewBox="0 0 88 64"
          fill="none"
          strokeWidth={1.5}
          strokeLinejoin="round"
          strokeLinecap="round"
          className="h-full stroke-fg-muted group-hover/media:stroke-fg-strong group-aria-selected/media:stroke-fg-strong"
        >
          {back ? <path d={back} className="fill-surface" /> : null}
          <path d={front} className="fill-raised" />
          {lines ? <path d={lines} /> : null}
        </svg>
        {icon ? (
          <span className="absolute inset-0 flex items-center justify-center pt-3 text-fg-secondary [&>svg]:size-5">{icon}</span>
        ) : null}
      </span>
      <span className="flex max-w-full items-center gap-2 text-caption">
        <span className="truncate">{label}</span>
        {version === undefined ? null : <span className="font-mono text-mono">{`v${version}`}</span>}
        {timecodeMs === undefined ? null : <span className="font-mono text-mono">{formatTimecode(timecodeMs)}</span>}
      </span>
      <span
        data-frame-edge=""
        className={cn(
          "pointer-events-none absolute inset-0 border-transparent",
          "group-aria-selected/media:border-2 group-aria-selected/media:border-fg-strong",
        )}
      />
    </div>
  );
}
