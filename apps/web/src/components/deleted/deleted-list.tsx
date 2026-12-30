"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ClapperboardIcon, FileIcon, FilmIcon, FolderIcon, LayersIcon, Trash2Icon, type LucideIcon } from "lucide-react";
import { Button, EmptyState, LoadMore, SkeletonRows, useToast } from "@/components/ui";
import { LoadProblem } from "@/components/hierarchy/not-available";
import { plural } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { since } from "@/lib/since";
import { useCursorList } from "@/lib/use-cursor-list";
import { pageDeleted, restoreDeleted, restoreErrorCopy, type DeletedItem, type DeletedKind } from "./deleted-api";

const KIND: Record<DeletedKind, { label: string; icon: LucideIcon }> = {
  project: { label: "Project", icon: ClapperboardIcon },
  project_container: { label: "Folder", icon: FolderIcon },
  deliverable: { label: "Video", icon: FilmIcon },
  version: { label: "Version", icon: LayersIcon },
  project_file: { label: "Raw file", icon: FileIcon },
  raw_folder: { label: "Raw folder", icon: FolderIcon },
};
const DAY = 86_400_000;
const itemsOf = (page: { items: DeletedItem[] }) => page.items;
const refOf = ({ kind, id }: DeletedItem) => `${kind}:${id}`;

const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

function untilPurge(iso: string): string {
  const days = (new Date(iso).getTime() - Date.now()) / DAY;
  return days <= 1 ? "within a day" : `in ${plural(Math.ceil(days), "day")}`;
}

export interface DeletedListProps {
  /** Left out for the workspace's own list, which only managers may read. */
  projectId?: string;
  /** Why nothing can be restored now. It is listed all the same. */
  readOnly?: string;
  /** What an empty list says: it speaks for no more than this list holds. */
  emptyMessage?: string;
}

/** What was deleted and is not gone yet, newest first. The server lists only what this person may restore. */
export function DeletedList({ projectId, readOnly, emptyMessage = "Nothing was deleted lately." }: DeletedListProps) {
  const client = useQueryClient();
  const { push } = useToast();
  const region = React.useRef<HTMLElement>(null);
  const [restoring, setRestoring] = React.useState<string | null>(null);
  const list = useCursorList({
    queryKey: ["deleted", projectId ?? "workspace"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => pageDeleted(projectId, cursor, signal),
    itemsOf,
  });

  const restore = async (item: DeletedItem) => {
    if (restoring !== null) return;
    setRestoring(refOf(item));
    try {
      await restoreDeleted(item, projectId);
      push({ message: `${item.name} is back.`, tone: "success" });
      // Its row goes, and the focus with it.
      region.current?.focus();
    } catch (error) {
      push({ message: restoreErrorCopy(error), tone: "urgent" });
    }
    // It comes back with all that was in it: videos, tasks, files, places in the tree.
    await client.invalidateQueries();
    setRestoring(null);
  };

  return (
    <section ref={region} tabIndex={-1} aria-label="Recently deleted" className="flex flex-col gap-3">
      {list.error && !list.first ? (
        <LoadProblem error={list.error} message="Could not load what was deleted." onRetry={() => void list.reload()} />
      ) : list.loading ? (
        <SkeletonRows />
      ) : list.items.length > 0 ? (
        <ul aria-label="Recently deleted" className="divide-y divide-subtle">
          {list.items.map((item) => {
            const { label, icon: Icon } = KIND[item.kind];
            return (
              <li key={refOf(item)} className="flex items-center gap-3 px-2 py-2">
                <Icon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4 shrink-0 text-fg-secondary" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body-sm text-fg-primary">{item.name}</p>
                  <p className="text-caption text-fg-muted">
                    {label} · Deleted {item.deletedBy ? `by ${item.deletedBy.name} ` : ""}
                    <time dateTime={item.deletedAt} title={dayOf(item.deletedAt)}>
                      {since(item.deletedAt)} ago
                    </time>
                    {" · Removed for good "}
                    <time dateTime={item.purgeAfter} title={dayOf(item.purgeAfter)}>
                      {untilPurge(item.purgeAfter)}
                    </time>
                  </p>
                </div>
                <Button
                  flat
                  size="sm"
                  variant="secondary"
                  aria-label={`Restore ${item.name}`}
                  loading={restoring === refOf(item)}
                  disabledReason={readOnly}
                  onClick={() => void restore(item)}
                >
                  Restore
                </Button>
              </li>
            );
          })}
        </ul>
      ) : list.hasMore ? null : (
        <EmptyState flat icon={<Trash2Icon strokeWidth={ICON_STROKE} />} message={emptyMessage} />
      )}
      {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
    </section>
  );
}
