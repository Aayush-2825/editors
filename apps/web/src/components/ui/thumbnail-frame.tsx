"use client";

import * as React from "react";
import { FilmIcon } from "lucide-react";
import { cn } from "@/lib/cn";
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
  className?: string;
}

const STATE_LABEL: Record<Exclude<ThumbnailState, "ready">, string> = {
  processing: "Processing",
  failed: "Failed",
  missing: "No preview",
};

/** Letterboxed on `--media-stage`. `alt=""`: the title sits next to it. */
export function ThumbnailFrame({
  src,
  state,
  aspect = "16:9",
  timecodeMs,
  version,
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
        "relative w-full overflow-hidden rounded-tile bg-media-stage",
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
          onError={() => setErroredSrc(src ?? null)}
          className="size-full object-contain"
        />
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-1 text-fg-muted">
          {resolved === "processing" ? (
            <Spinner />
          ) : (
            <FilmIcon aria-hidden="true" className="size-5" />
          )}
          <span className="text-caption">{STATE_LABEL[resolved as Exclude<ThumbnailState, "ready">]}</span>
        </div>
      )}
      {version !== undefined ? (
        <VersionChip number={version} className="absolute top-1 left-1" />
      ) : null}
      {timecodeMs !== undefined ? (
        <span className="absolute right-1 bottom-1 rounded-sm bg-scrim px-1.5 font-mono text-mono text-fg-strong">
          {formatTimecode(timecodeMs)}
        </span>
      ) : null}
    </div>
  );
}
