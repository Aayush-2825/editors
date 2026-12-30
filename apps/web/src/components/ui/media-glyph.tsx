import * as React from "react";
import { CodecArt, type CodecArtName } from "@/components/icons/codec-art";
import { cn } from "@/lib/cn";
import { formatTimecode } from "./timecode";

const SHAPES = {
  client: "folder-peek",
  "empty-folder": "folder-empty",
  folder: "folder-peek",
  project: "folder-film",
  video: "video",
  /** A video not made yet: an empty slate, and a dashed edge. */
  planned: "planned-video",
  image: "image",
  sound: "audio",
  text: "doc",
  file: "doc",
} satisfies Record<string, CodecArtName>;

export type GlyphShape = keyof typeof SHAPES;

/** Over the picture, so that a wider edge moves nothing. In a `MediaItem` it answers to hover and selection. */
export const FrameEdge = ({ className }: { className?: string }) => (
  <span
    data-frame-edge=""
    className={cn(
      "pointer-events-none absolute inset-0 border border-frame group-hover/media:border-control",
      "group-aria-selected/media:border-2 group-aria-selected/media:border-solid group-aria-selected/media:border-fg-strong",
      className,
    )}
  />
);

export interface MediaGlyphProps {
  shape: GlyphShape;
  /** The type of a `text` or a `file`: "TXT". */
  badge?: string;
  /** One or two words at the bottom: why there is no picture. */
  label?: string;
  /** Version display number. */
  version?: number;
  timecodeMs?: number;
}

/**
 * What stands in a grid for a thing without a picture: a flat 16:9 frame with its drawing
 * in the middle, and its words where a picture has them. In a frame as small as a thumbnail
 * the drawing shrinks with it and there is no room for words.
 */
export function MediaGlyph({ shape, badge, label, version, timecodeMs }: MediaGlyphProps) {
  const art: CodecArtName = shape === "text" && badge === "PDF" ? "pdf" : SHAPES[shape];
  // A folder fills the frame; anything else leaves room for the words under it.
  const isFolder = art.startsWith("folder-");
  return (
    <div className="@container relative flex aspect-video w-full items-center justify-center bg-surface">
      <CodecArt name={art} glyph={shape} className={cn("w-auto", isFolder ? "h-full" : "h-2/3")} />
      {version === undefined ? null : (
        <span className="absolute top-2 left-2 hidden font-mono text-mono text-fg-secondary @3xs:block">{`v${version}`}</span>
      )}
      <span className="absolute inset-x-3 bottom-2 hidden items-end gap-2 text-caption text-fg-muted @3xs:flex">
        {badge ? (
          <span data-badge="" className="shrink-0 font-semibold text-fg-secondary">
            {badge}
          </span>
        ) : null}
        {label ? <span className="min-w-0 truncate">{label}</span> : null}
        {timecodeMs === undefined ? null : <span className="ml-auto font-mono text-mono">{formatTimecode(timecodeMs)}</span>}
      </span>
      <FrameEdge className={cn("border-subtle", shape === "planned" && "border-dashed border-frame")} />
    </div>
  );
}
