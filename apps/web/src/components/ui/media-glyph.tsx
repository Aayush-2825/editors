import * as React from "react";
import { cn } from "@/lib/cn";
import { formatTimecode } from "./timecode";

const PLAY = "M55 25.5a2.5 2.5 0 0 1 3.8-2.1l17 10.5a2.5 2.5 0 0 1 0 4.2l-17 10.5a2.5 2.5 0 0 1-3.8-2.1Z";
const FOLDER_BACK = "M0 10a6 6 0 0 1 6-6h28a6 6 0 0 1 4.3 1.8L45 12h77a6 6 0 0 1 6 6v34H0Z";
const HOLES = Array.from({ length: 10 }, (_, index) => 4 + index * 12.6);
const SLATS = Array.from({ length: 6 }, (_, index) => 12 + index * 22);
const WAVE = [10, 18, 14, 28, 40, 24, 34, 52, 62, 44, 56, 36, 48, 28, 38, 22, 30, 14, 20, 10];

const Page = ({ badge, paper }: { badge?: string; paper: boolean }) => (
  <>
    <path d="M6 0h98l24 24v42a6 6 0 0 1-6 6H6a6 6 0 0 1-6-6V6a6 6 0 0 1 6-6Z" className={paper ? "fill-glyph-paper" : "fill-glyph-front"} />
    <path d="M104 0v18a6 6 0 0 0 6 6h18Z" className={paper ? "fill-glyph-edge" : "fill-glyph-back"} />
    {paper ? <path d="M12 14h44v4H12ZM12 26h78v3H12ZM12 34h70v3H12ZM12 42h76v3H12Z" className="fill-glyph-edge" /> : null}
    {badge ? (
      <text x="12" y="62" fontSize="12" className={cn("font-sans font-bold", paper ? "fill-glyph-back" : "fill-glyph-paper")}>
        {badge}
      </text>
    ) : null}
  </>
);

const Folder = ({ filled }: { filled: boolean }) => (
  <>
    <path d={FOLDER_BACK} className="fill-glyph-back" />
    {filled ? <rect x="7" y="17" width="114" height="20" rx="3" className="fill-glyph-paper" /> : null}
    <rect y="24" width="128" height="48" rx="6" className="fill-glyph-front" />
  </>
);

/** Solid drawings in three greys, each as large as a picture: 16:9. */
const SHAPES = {
  client: () => (
    <>
      <path d="M46 18v-9a6 6 0 0 1 6-6h24a6 6 0 0 1 6 6v9" fill="none" strokeWidth="6" className="stroke-glyph-back" />
      <rect y="15" width="128" height="57" rx="7" className="fill-glyph-front" />
      <path d="M0 40h128v3H0Z" className="fill-glyph-back" />
      <rect x="57" y="35" width="14" height="13" rx="2" className="fill-glyph-paper" />
    </>
  ),
  "empty-folder": () => <Folder filled={false} />,
  folder: () => <Folder filled />,
  /** A clapperboard, open. */
  project: () => (
    <>
      <g transform="rotate(-5 2 22)">
        <rect y="10" width="127" height="12" rx="3" className="fill-glyph-paper" />
        {SLATS.map((x) => (
          <path key={x} d={`M${x} 10h11l-7 12h-11Z`} className="fill-glyph-back" />
        ))}
      </g>
      <path d="M0 24h128v42a6 6 0 0 1-6 6H6a6 6 0 0 1-6-6Z" className="fill-glyph-front" />
      <path d="M12 38h40v4H12ZM12 52h68v4H12Z" className="fill-glyph-back" />
    </>
  ),
  /** A piece of film. */
  video: () => (
    <>
      <rect width="128" height="72" rx="5" className="fill-glyph-front" />
      <path d="M0 11h128v50H0Z" className="fill-glyph-back" />
      {HOLES.flatMap((x) =>
        [3, 64].map((y) => <rect key={`${x}-${y}`} x={x} y={y} width="7" height="5" rx="1.5" className="fill-canvas" />),
      )}
      <path d={PLAY} className="fill-glyph-paper" />
    </>
  ),
  /** The same film, not made yet. */
  planned: () => (
    <>
      <rect x="1" y="1" width="126" height="70" rx="5" fill="none" strokeWidth="1.5" strokeDasharray="6 5" className="stroke-glyph-edge" />
      <path d={PLAY} className="fill-glyph-edge" />
    </>
  ),
  /** A print with its white border. */
  image: () => (
    <>
      <rect width="128" height="72" rx="5" className="fill-glyph-paper" />
      <rect x="5" y="5" width="118" height="62" rx="2" className="fill-glyph-back" />
      <circle cx="94" cy="21" r="7" className="fill-glyph-paper" />
      <path d="M5 56 38 24l24 24 13-12 48 30a2 2 0 0 1-2 1H7a2 2 0 0 1-2-2Z" className="fill-glyph-edge" />
    </>
  ),
  sound: () => (
    <>
      {WAVE.map((height, index) => (
        <rect
          key={index}
          x={index * 6.5}
          y={36 - height / 2}
          width="4"
          height={height}
          rx="2"
          className={index > 5 && index < 14 ? "fill-glyph-paper" : "fill-glyph-front"}
        />
      ))}
    </>
  ),
  text: (badge?: string) => <Page paper badge={badge} />,
  file: (badge?: string) => <Page paper={false} badge={badge} />,
} satisfies Record<string, (badge?: string) => React.ReactNode>;

export type GlyphShape = keyof typeof SHAPES;

export interface MediaGlyphProps {
  shape: GlyphShape;
  /** The type of a `text` or a `file`, written on its page: "TXT". */
  badge?: string;
  /** One or two words at the bottom: why there is no picture. */
  label?: string;
  /** Version display number. */
  version?: number;
  timecodeMs?: number;
}

const CHIP = "rounded-control bg-scrim px-1 text-fg-strong";

/**
 * What stands in a grid for a thing without a picture: a drawing of it, as large as a
 * picture, with its words where a picture has them.
 */
export function MediaGlyph({ shape, badge, label, version, timecodeMs }: MediaGlyphProps) {
  return (
    <div className="relative aspect-video w-full">
      <svg
        data-glyph={shape}
        aria-hidden="true"
        viewBox="0 0 128 72"
        className="size-full group-hover/media:brightness-125 group-aria-selected/media:brightness-125"
      >
        {SHAPES[shape](badge)}
      </svg>
      {/* Film has its holes along the edge, so its words stand further in. */}
      <span className={cn("absolute inset-x-2 flex flex-col items-start", shape === "video" ? "inset-y-1/5" : "inset-y-2")}>
        {version === undefined ? null : <span className={cn(CHIP, "font-mono text-mono")}>{`v${version}`}</span>}
        <span className="mt-auto flex w-full items-end gap-2">
          {label ? <span className={cn(CHIP, "min-w-0 truncate text-caption")}>{label}</span> : null}
          {timecodeMs === undefined ? null : (
            <span className={cn(CHIP, "ml-auto font-mono text-mono")}>{formatTimecode(timecodeMs)}</span>
          )}
        </span>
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
