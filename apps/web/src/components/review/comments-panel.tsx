"use client";

import * as React from "react";
import { MessageSquareIcon } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { CommentThread, type CommentThreadProps } from "./comment-thread";
import type { ReviewNote } from "./notes";

export type NoteFilter = "all" | "open" | "team" | "client";

const EXTERNAL_FILTERS = [
  { value: "all", label: "All" },
  { value: "open", label: "Open" },
] as const;
const STAFF_FILTERS = [
  ...EXTERNAL_FILTERS,
  { value: "team", label: "Team" },
  { value: "client", label: "Client" },
] as const;

const MATCHES: Record<NoteFilter, (note: ReviewNote) => boolean> = {
  all: () => true,
  open: (note) => !note.resolved,
  team: (note) => note.audience === "internal",
  client: (note) => note.audience === "client",
};

export interface CommentsPanelProps
  extends Omit<CommentThreadProps, "note" | "replies" | "selected" | "showAudience"> {
  notes: ReviewNote[];
  staff: boolean;
  selectedId: string | null;
  filter: NoteFilter;
  onFilter: (filter: NoteFilter) => void;
}

/** Threads in timeline order, general notes last. */
export function CommentsPanel({ notes, staff, selectedId, filter, onFilter, ...thread }: CommentsPanelProps) {
  const threads = notes
    .filter((note) => note.parentId === null && MATCHES[filter](note))
    .sort((a, b) => (a.frame ?? Infinity) - (b.frame ?? Infinity) || 0);

  return (
    <div className="flex flex-col gap-3 lg:min-h-0 lg:flex-1">
      <SegmentedControl
        aria-label="Show"
        options={staff ? STAFF_FILTERS : EXTERNAL_FILTERS}
        value={filter}
        onChange={onFilter}
      />
      {/* The padding keeps focus rings from being clipped. */}
      <div data-scroll className="lg:-m-1 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:p-1">
      {threads.length ? (
        <ul className="flex flex-col gap-2">
          {threads.map((note) => (
            <CommentThread
              key={note.id}
              {...thread}
              note={note}
              replies={notes.filter((reply) => reply.parentId === note.id)}
              selected={note.id === selectedId}
              showAudience={staff}
            />
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={<MessageSquareIcon aria-hidden="true" className="size-5" />}
          message={notes.length ? "Nothing matches this filter." : "Pause on any frame to leave a timestamped note."}
        />
      )}
      </div>
    </div>
  );
}
