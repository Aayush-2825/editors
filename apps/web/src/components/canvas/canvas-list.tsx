import * as React from "react";
import { Button, DataTable, StatusLabel, Timecode, type DataTableColumn } from "@/components/ui";
import { KIND_LABEL, NOT_AVAILABLE, readingOrder } from "./navigation";
import { PlayerSlot, usePlayer } from "./player";
import type { CanvasEdge, CanvasItem } from "./types";

export interface CanvasListProps {
  items: readonly CanvasItem[];
  edges: readonly CanvasEdge[];
  onOpen?: (id: string) => void;
}

/** The same items as a plain table: for a screen reader, and for a small screen. */
export function CanvasList({ items, edges, onOpen }: CanvasListProps) {
  const rows = React.useMemo(() => readingOrder(items), [items]);
  const leadsTo = React.useMemo(() => {
    const titles = new Map(items.map((item) => [item.id, item.view?.title ?? NOT_AVAILABLE]));
    const found = new Map<string, string[]>();
    for (const { from, to } of edges) found.set(from, [...(found.get(from) ?? []), titles.get(to) ?? NOT_AVAILABLE]);
    return found;
  }, [items, edges]);

  const columns: DataTableColumn<CanvasItem>[] = [
    { id: "title", header: "Item", cell: (item) => <Title item={item} leadsTo={leadsTo.get(item.id)} onOpen={onOpen} /> },
    { id: "kind", header: "Kind", hideOnMobile: true, className: "whitespace-nowrap", cell: (item) => (item.view ? KIND_LABEL[item.kind] : null) },
    { id: "state", header: "State", cell: ({ view }) => (view?.state ? <StatusLabel {...view.state} /> : null) },
    { id: "length", header: "Length", numeric: true, hideOnMobile: true, cell: ({ view }) => (view?.durationMs ? <Timecode ms={view.durationMs} /> : null) },
    { id: "play", header: "Video", className: "text-right", cell: (item) => <PlayButton item={item} /> },
  ];
  return <DataTable caption="Items on the canvas" columns={columns} rows={rows} getRowId={(item) => item.id} className="min-h-0 flex-1 px-4" />;
}

function Title({ item, leadsTo, onOpen }: { item: CanvasItem; leadsTo?: string[]; onOpen?: (id: string) => void }) {
  const isPlaying = usePlayer().activeId === item.id;
  if (!item.view) return <span className="text-fg-muted">{NOT_AVAILABLE}</span>;
  return (
    <div className="py-1">
      {onOpen ? (
        <Button flat variant="ghost" onClick={() => onOpen(item.id)} className="min-h-11 whitespace-normal text-left">
          {item.view.title}
        </Button>
      ) : (
        <p>{item.view.title}</p>
      )}
      {item.view.text ? <p className="line-clamp-2 text-body-sm text-fg-secondary">{item.view.text}</p> : null}
      {leadsTo ? <p className="line-clamp-2 text-caption text-fg-muted">{`Leads to ${leadsTo.join(", ")}`}</p> : null}
      {isPlaying ? (
        <div className="relative mt-2 aspect-video w-full max-w-md">
          <PlayerSlot />
        </div>
      ) : null}
    </div>
  );
}

function PlayButton({ item }: { item: CanvasItem }) {
  const { activeId, play, stop } = usePlayer();
  if (!item.view?.playable) return null;
  const { title } = item.view;
  const isPlaying = activeId === item.id;
  return (
    <Button
      flat
      variant="ghost"
      aria-label={`${isPlaying ? "Stop" : "Play"} ${title}`}
      onClick={() => (isPlaying ? stop() : play({ id: item.id, title }))}
      className="min-h-11 min-w-11"
    >
      {isPlaying ? "Stop" : "Play"}
    </Button>
  );
}
