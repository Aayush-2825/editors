"use client";

import * as React from "react";
import { FilmIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { Spinner } from "./spinner";
import { formatTimecode } from "./timecode";
import { VersionChip } from "./version-chip";

export type ThumbnailState = "ready" | "processing" | "failed" | "missing";

export interface ResolveThumbnailInput {
  src?: string | null;
  state?: ThumbnailState;
  /** The image element reported an error. */
  errored?: boolean;
}

/**
 * What to draw. A source that fails to load becomes `missing`, so alt text can
 * never render over a broken image (DESIGN_SYSTEM 11.13).
 */
export function resolveThumbnailState({
  src,
  state = "ready",
  errored = false,
}: ResolveThumbnailInput): ThumbnailState {
  if (state === "processing" || state === "failed" || state === "missing") return state;
  if (!src || errored) return "missing";
  return "ready";
}

export interface ThumbnailFrameProps {
  src?: string | null;
  state?: ThumbnailState;
  aspect?: "16:9" | "9:16";
  /** Duration or position in ms; shown bottom right as MM:SS. */
  timecodeMs?: number;
  /** Version display number; shown top left. */
  version?: number;
  /**
   * The flat look of DESIGN_SYSTEM 12.4: a surface step and a hairline, badges on a
   * scrim. In a `MediaItem` the hairline answers to hover and selection. New and
   * moved screens set it.
   */
  flat?: boolean;
  className?: string;
}

const STATE_LABEL: Record<Exclude<ThumbnailState, "ready">, string> = {
  processing: "Processing",
  failed: "Failed",
  missing: "No preview",
};

/** Letterboxed on `--media-stage`, or on `--bg-surface` when flat. `alt=""`: the title sits next to it. */
export function ThumbnailFrame({
  src,
  state,
  aspect = "16:9",
  timecodeMs,
  version,
  flat = false,
  className,
}: ThumbnailFrameProps) {
  const [erroredSrc, setErroredSrc] = React.useState<string | null>(null);
  const resolved = resolveThumbnailState({
    src,
    state,
    errored: Boolean(src) && erroredSrc === src,
  });

  return (
    <div
      data-state={resolved}
      className={cn(
        "relative w-full overflow-hidden",
        flat ? "bg-surface" : "rounded-tile bg-media-stage",
        aspect === "16:9" ? "aspect-video" : "aspect-9/16",
        className,
      )}
    >
      {resolved === "ready" && src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          loading="lazy"
          // The item around it is what one drags; a dragged picture would arrive as a file from disk.
          draggable={false}
          onError={() => setErroredSrc(src ?? null)}
          className="size-full object-contain"
        />
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-1 text-fg-muted">
          {resolved === "processing" ? (
            <Spinner />
          ) : (
            <FilmIcon aria-hidden="true" strokeWidth={flat ? ICON_STROKE : undefined} className={flat ? "size-4" : "size-5"} />
          )}
          <span className="text-caption">{STATE_LABEL[resolved as Exclude<ThumbnailState, "ready">]}</span>
        </div>
      )}
      {version === undefined ? null : flat ? (
        <span className="absolute top-2 left-2 rounded-control bg-scrim px-1 font-mono text-mono text-fg-strong">{`v${version}`}</span>
      ) : (
        <VersionChip number={version} className="absolute top-1 left-1" />
      )}
      {timecodeMs === undefined ? null : flat ? (
        <FlatTimecode ms={timecodeMs} />
      ) : (
        <span className="absolute right-1 bottom-1 rounded-sm bg-scrim px-1.5 font-mono text-mono text-fg-strong">
          {formatTimecode(timecodeMs)}
        </span>
      )}
      {flat ? <FrameEdge /> : null}
    </div>
  );
}

/** Over the picture, so that a wider edge moves nothing. */
const FrameEdge = () => (
  <span
    data-frame-edge=""
    className={cn(
      "pointer-events-none absolute inset-0 border border-frame group-hover/media:border-control",
      "group-aria-selected/media:border-2 group-aria-selected/media:border-fg-strong",
    )}
  />
);

const FlatTimecode = ({ ms }: { ms: number }) => (
  <span className="absolute right-2 bottom-2 rounded-control bg-scrim px-1 font-mono text-mono text-fg-strong">
    {formatTimecode(ms)}
  </span>
);

export interface PlaceholderFrameProps {
  /** A lucide icon with `strokeWidth={ICON_STROKE}`. */
  icon: React.ReactNode;
  /** One or two words: what it is, or why there is no picture. */
  label: string;
  timecodeMs?: number;
}

/** The flat frame for what has no picture: a folder, a document, a file that browsers cannot draw. */
export function PlaceholderFrame({ icon, label, timecodeMs }: PlaceholderFrameProps) {
  return (
    <div className="relative flex aspect-video w-full flex-col items-center justify-center gap-1 overflow-hidden bg-surface text-fg-muted">
      <span aria-hidden="true" className="[&>svg]:size-4">
        {icon}
      </span>
      <span className="text-caption">{label}</span>
      {timecodeMs === undefined ? null : <FlatTimecode ms={timecodeMs} />}
      <FrameEdge />
    </div>
  );
}
