"use client";

import * as React from "react";
import { MessageSquareIcon } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ICON_STROKE } from "@/lib/icon-stroke";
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
    <div className="flex flex-col gap-1">
      {notes.length ? (
        <SegmentedControl
          aria-label="Show"
          options={staff ? STAFF_FILTERS : EXTERNAL_FILTERS}
          value={filter}
          onChange={onFilter}
          className="self-start"
        />
      ) : null}
      {threads.length ? (
        <ul aria-label="Comments" className="divide-y divide-subtle">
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
          flat
          icon={<MessageSquareIcon strokeWidth={ICON_STROKE} />}
          message={notes.length ? "Nothing matches this filter." : "No comments yet."}
        />
      )}
    </div>
  );
}
