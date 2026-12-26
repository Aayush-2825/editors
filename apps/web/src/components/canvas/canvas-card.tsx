import * as React from "react";
import { PlayIcon } from "lucide-react";
import { MediaGlyph, StatusLabel, ThumbnailFrame } from "@/components/ui";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { KIND_LABEL, NOT_AVAILABLE } from "./navigation";
import { PlayerSlot, usePlayer } from "./player";
import type { CanvasItem, CanvasItemView } from "./types";

/** The kinds that are a picture first, whether there is one yet or not. */
const PICTURED = new Set<CanvasItem["kind"]>(["storyboard_frame", "project_file", "deliverable"]);

export interface CanvasCardProps {
  item: CanvasItem;
  /** A block with a title: too small to read, or too many pictures at once. */
  flat: boolean;
}

/**
 * One item of the board: a picture or words, a line of title and a line of state, on the
 * colour of the board, so that an arrow behind it does not run through the words.
 */
export const CanvasCard = React.memo(function CanvasCard({ item, flat }: CanvasCardProps) {
  const { kind, view } = item;
  const isPlaying = usePlayer().activeId === item.id;
  if (!view) {
    return <p className="flex size-full items-center justify-center border border-dashed border-frame bg-canvas text-body-sm text-fg-muted">{NOT_AVAILABLE}</p>;
  }
  if (flat && !isPlaying) {
    return <p className="size-full overflow-hidden bg-selected p-2 text-h1 text-fg-primary">{view.title}</p>;
  }
  if (PICTURED.has(kind)) {
    return (
      <div className="group/media flex size-full flex-col gap-1 bg-canvas">
        <Picture item={item} view={view} isPlaying={isPlaying} />
        <p className="truncate text-body-sm text-fg-primary">{view.title}</p>
        <State kind={kind} view={view} />
      </div>
    );
  }
  return (
    <div className={cn("flex size-full flex-col gap-1 border-t bg-canvas pt-2", kind === "note" ? "border-status-attention" : "border-control")}>
      <p className={cn("text-body-sm text-fg-primary", view.text ? "truncate font-semibold" : "line-clamp-4")}>{view.title}</p>
      {view.text ? <p className="line-clamp-3 text-body-sm text-fg-secondary">{view.text}</p> : null}
      <div className="mt-auto">
        <State kind={kind} view={view} />
      </div>
    </div>
  );
});

function State({ kind, view }: { kind: CanvasItem["kind"]; view: CanvasItemView }) {
  return (
    <p className="flex items-center justify-between gap-2 text-caption text-fg-muted">
      {view.state ? <StatusLabel status={view.state.status} label={view.state.label} /> : null}
      <span className="ml-auto">{KIND_LABEL[kind]}</span>
    </p>
  );
}

function Picture({ item, view, isPlaying }: { item: CanvasItem; view: CanvasItemView; isPlaying: boolean }) {
  const { play } = usePlayer();
  const picture = view.posterUrl ? (
    <ThumbnailFrame flat src={view.posterUrl} timecodeMs={view.durationMs} version={view.version} />
  ) : (
    <MediaGlyph shape={item.kind === "storyboard_frame" ? "image" : "video"} label="No preview" version={view.version} timecodeMs={view.durationMs} />
  );
  return (
    <div className="relative">
      {picture}
      {isPlaying ? (
        <PlayerSlot />
      ) : view.playable ? (
        // The whole picture is the target, so that it can be hit when the board is small as well.
        // Out of the tab order: the item has the focus, and Enter on it does the same.
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Play ${view.title}`}
          onClick={() => play({ id: item.id, title: view.title })}
          className="absolute inset-0 flex min-h-11 min-w-11 items-end p-2"
        >
          <span aria-hidden="true" className="flex size-6 items-center justify-center rounded-control bg-scrim text-fg-strong">
            <PlayIcon strokeWidth={ICON_STROKE} className="size-4" />
          </span>
        </button>
      ) : null}
    </div>
  );
}
