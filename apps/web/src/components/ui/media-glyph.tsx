import * as React from "react";
import { cn } from "@/lib/cn";
import { formatTimecode } from "./timecode";

const PAGE = "M6 4h30l18 18v42a6 6 0 0 1-6 6H6a6 6 0 0 1-6-6V10a6 6 0 0 1 6-6Z";
const HOLES = [8, 24, 40, 56, 72].flatMap((x) => [16, 60].map((y) => ({ x, y })));

const Page = ({ badge, paper }: { badge?: string; paper: boolean }) => (
  <>
    <path d={PAGE} className={paper ? "fill-glyph-paper" : "fill-glyph-front"} />
    <path d="M36 4v12a6 6 0 0 0 6 6h12Z" className={paper ? "fill-glyph-edge" : "fill-glyph-back"} />
    {paper ? <path d="M9 24h18v3H9ZM9 32h34v3H9ZM9 40h26v3H9Z" className="fill-glyph-edge" /> : null}
    {badge ? (
      <text
        x="9"
        y="61"
        fontSize="11"
        textLength={badge.length > 4 ? 36 : undefined}
        lengthAdjust="spacingAndGlyphs"
        className={cn("font-sans font-bold", paper ? "fill-glyph-back" : "fill-glyph-paper")}
      >
        {badge}
      </text>
    ) : null}
  </>
);

/** Solid drawings of one height in three greys, each as wide as it needs to be. */
const SHAPES = {
  client: {
    width: 88,
    draw: () => (
      <>
        <path d="M31 22v-8a5 5 0 0 1 5-5h16a5 5 0 0 1 5 5v8" fill="none" strokeWidth="5" className="stroke-glyph-back" />
        <rect y="20" width="88" height="50" rx="6" className="fill-glyph-front" />
        <path d="M0 42h88v3H0Z" className="fill-glyph-back" />
        <rect x="38" y="38" width="12" height="11" rx="2" className="fill-glyph-paper" />
      </>
    ),
  },
  "empty-folder": {
    width: 88,
    draw: () => (
      <>
        <path d="M0 14a6 6 0 0 1 6-6h20a6 6 0 0 1 4.3 1.8L36 16h46a6 6 0 0 1 6 6v30H0Z" className="fill-glyph-back" />
        <rect y="26" width="88" height="44" rx="6" className="fill-glyph-front" />
      </>
    ),
  },
  folder: {
    width: 88,
    draw: () => (
      <>
        <path d="M0 14a6 6 0 0 1 6-6h20a6 6 0 0 1 4.3 1.8L36 16h46a6 6 0 0 1 6 6v30H0Z" className="fill-glyph-back" />
        <rect x="6" y="20" width="76" height="20" rx="3" className="fill-glyph-paper" />
        <rect y="27" width="88" height="43" rx="6" className="fill-glyph-front" />
      </>
    ),
  },
  /** A clapperboard, open. */
  project: {
    width: 88,
    draw: () => (
      <>
        <g transform="rotate(-9 2 26)">
          <rect y="14" width="86" height="11" rx="3" className="fill-glyph-paper" />
          <path d="M12 14h10l-7 11H5ZM32 14h10l-7 11H25ZM52 14h10l-7 11H45ZM72 14h10l-7 11H65Z" className="fill-glyph-back" />
        </g>
        <path d="M0 27h88v37a6 6 0 0 1-6 6H6a6 6 0 0 1-6-6Z" className="fill-glyph-front" />
        <path d="M10 40h28v4H10ZM10 52h46v4H10Z" className="fill-glyph-back" />
      </>
    ),
  },
  /** A piece of film. */
  video: {
    width: 88,
    draw: () => (
      <>
        <rect y="10" width="88" height="60" rx="6" className="fill-glyph-front" />
        <path d="M0 26h88v28H0Z" className="fill-glyph-back" />
        {HOLES.map(({ x, y }) => (
          <rect key={`${x}-${y}`} x={x} y={y} width="8" height="5" rx="1.5" className="fill-canvas" />
        ))}
        <path d="M37 32.5a1.5 1.5 0 0 1 2.3-1.3l12 7.5a1.5 1.5 0 0 1 0 2.6l-12 7.5a1.5 1.5 0 0 1-2.3-1.3Z" className="fill-glyph-paper" />
      </>
    ),
  },
  /** The same film, not made yet. */
  planned: {
    width: 88,
    draw: () => (
      <>
        <rect x="1" y="11" width="86" height="58" rx="6" fill="none" strokeWidth="2" strokeDasharray="6 5" className="stroke-glyph-edge" />
        <path d="M37 32.5a1.5 1.5 0 0 1 2.3-1.3l12 7.5a1.5 1.5 0 0 1 0 2.6l-12 7.5a1.5 1.5 0 0 1-2.3-1.3Z" className="fill-glyph-edge" />
      </>
    ),
  },
  /** A print with its white border. */
  image: {
    width: 80,
    draw: () => (
      <>
        <rect y="10" width="80" height="60" rx="5" className="fill-glyph-paper" />
        <rect x="5" y="15" width="70" height="50" rx="2" className="fill-glyph-back" />
        <circle cx="58" cy="28" r="5" className="fill-glyph-paper" />
        <path d="M5 57 25 35l15 16 9-9 26 21v0a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z" className="fill-glyph-edge" />
      </>
    ),
  },
  sound: {
    width: 88,
    draw: () => (
      <>
        {[10, 22, 38, 26, 50, 60, 34, 46, 24, 12].map((height, index) => (
          <rect
            key={index}
            x={index * 9}
            y={40 - height / 2}
            width="5"
            height={height}
            rx="2.5"
            className={index > 2 && index < 8 ? "fill-glyph-paper" : "fill-glyph-front"}
          />
        ))}
      </>
    ),
  },
  text: { width: 54, draw: (badge?: string) => <Page paper badge={badge} /> },
  file: { width: 54, draw: (badge?: string) => <Page paper={false} badge={badge} /> },
} satisfies Record<string, { width: number; draw: (badge?: string) => React.ReactNode }>;

export type GlyphShape = keyof typeof SHAPES;

export interface MediaGlyphProps {
  shape: GlyphShape;
  /** The type of a `text` or a `file`, written on its page: "TXT". */
  badge?: string;
  /** One or two words beside it: why there is no picture. */
  label?: string;
  /** Version display number. */
  version?: number;
  timecodeMs?: number;
}

/**
 * What stands in a grid for a thing without a picture: a drawing of it, with no box
 * around it. It stands on the line where a picture ends, over the first letter of the
 * title, so that both can share a row.
 */
export function MediaGlyph({ shape, badge, label, version, timecodeMs }: MediaGlyphProps) {
  const { width, draw } = SHAPES[shape];
  return (
    <div className="relative flex aspect-video w-full items-end gap-3 pb-1 max-sm:aspect-auto text-caption text-fg-muted">
      <svg
        data-glyph={shape}
        aria-hidden="true"
        viewBox={`0 0 ${width} 72`}
        className="h-11/12 max-h-28 shrink-0 max-sm:h-24 group-hover/media:brightness-125 group-aria-selected/media:brightness-125"
      >
        {draw(badge)}
      </svg>
      <span className="flex min-w-0 flex-col">
        {version === undefined ? null : <span className="font-mono text-mono text-fg-secondary">{`v${version}`}</span>}
        {timecodeMs === undefined ? null : <span className="font-mono text-mono">{formatTimecode(timecodeMs)}</span>}
        {label ? <span>{label}</span> : null}
      </span>
      <span
        data-frame-edge=""
        className={cn(
          "pointer-events-none absolute -inset-1 border-transparent",
          "group-aria-selected/media:border-2 group-aria-selected/media:border-fg-strong",
        )}
      />
    </div>
  );
}
