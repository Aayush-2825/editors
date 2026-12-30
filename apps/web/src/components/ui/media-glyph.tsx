import * as React from "react";
import {
  AudioLinesIcon,
  BriefcaseIcon,
  ClapperboardIcon,
  FileIcon,
  FileTextIcon,
  FilmIcon,
  FolderIcon,
  ImageIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { FolderArt } from "./folder-art";
import { formatTimecode } from "./timecode";

const SHAPES = {
  client: BriefcaseIcon,
  "empty-folder": FolderIcon,
  folder: FolderIcon,
  project: ClapperboardIcon,
  video: FilmIcon,
  /** The same film, not made yet: its edge is dashed. */
  planned: FilmIcon,
  image: ImageIcon,
  sound: AudioLinesIcon,
  text: FileTextIcon,
  file: FileIcon,
} satisfies Record<string, LucideIcon>;

export type GlyphShape = keyof typeof SHAPES;

/** What is not there, or not yet, is a step quieter. */
const QUIET = new Set<GlyphShape>(["planned"]);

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
 * What stands in a grid for a thing without a picture: a flat 16:9 frame with one thin
 * icon in the middle (a folder is drawn instead), and its words where a picture has them. In a frame as small as a
 * thumbnail the icon is 16px and there is no room for words.
 */
export function MediaGlyph({ shape, badge, label, version, timecodeMs }: MediaGlyphProps) {
  const Icon = SHAPES[shape];
  return (
    <div className="@container relative flex aspect-video w-full items-center justify-center bg-surface">
      {shape === "folder" || shape === "empty-folder" ? (
        <FolderArt shape={shape} className="h-full w-auto" />
      ) : (
        <Icon
          data-glyph={shape}
          aria-hidden="true"
          strokeWidth={ICON_STROKE}
          className={cn("size-4 @3xs:size-6", QUIET.has(shape) ? "text-fg-muted" : "text-fg-secondary")}
        />
      )}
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
