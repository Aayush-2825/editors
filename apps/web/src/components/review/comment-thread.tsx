import * as React from "react";
import { ReplyIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { ActionButton } from "@/components/ui/action-button";
import { Button } from "@/components/ui/button";
import type { ReviewNote } from "./notes";

export interface CommentThreadProps {
  note: ReviewNote;
  replies: ReviewNote[];
  selected: boolean;
  /** Staff see who each thread reaches. */
  showAudience: boolean;
  timecode: (frame: number) => string;
  onOpen: (note: ReviewNote) => void;
  onReply?: (note: ReviewNote) => void;
  onResolve: (note: ReviewNote, resolved: boolean) => Promise<void>;
}

export function CommentThread({
  note,
  replies,
  selected,
  showAudience,
  timecode,
  onOpen,
  onReply,
  onResolve,
}: CommentThreadProps) {
  const ref = React.useRef<HTMLLIElement>(null);
  React.useEffect(() => {
    if (selected) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  return (
    <li
      ref={ref}
      data-note={note.id}
      aria-current={selected ? "true" : undefined}
      className={cn("flex flex-col gap-1.5 rounded-well border border-subtle p-3", selected && "bg-selected")}
    >
      <div className="flex flex-wrap items-center gap-2 text-caption">
        <span className="font-semibold text-fg-strong">{note.author}</span>
        {showAudience ? (
          <span className={note.audience === "client" ? "text-status-info-fg" : "text-fg-secondary"}>
            {note.audience === "client" ? "Client" : "Team"}
          </span>
        ) : null}
        {note.resolved ? <span className="text-fg-muted">Resolved</span> : null}
        {note.frame !== null ? (
          <button
            type="button"
            aria-label={`Go to ${timecode(note.frame)}`}
            onClick={() => onOpen(note)}
            className="ml-auto rounded-tile font-mono text-mono text-fg-secondary tabular-nums hover:text-fg-strong"
          >
            {timecode(note.frame)}
          </button>
        ) : (
          <span className="ml-auto text-fg-muted">General</span>
        )}
      </div>
      <p className="text-body whitespace-pre-wrap text-fg-primary">{note.body}</p>
      {replies.length ? (
        <ul className="flex flex-col gap-1.5 border-l border-subtle pl-3">
          {replies.map((reply) => (
            <li key={reply.id} className="text-body-sm">
              <span className="font-semibold text-fg-strong">{reply.author}</span>
              <p className="whitespace-pre-wrap text-fg-primary">{reply.body}</p>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center gap-2">
        {onReply ? (
          <Button size="sm" variant="ghost" onClick={() => onReply(note)}>
            <ReplyIcon aria-hidden="true" className="size-3.5" />
            Reply
          </Button>
        ) : null}
        <ActionButton
          size="sm"
          variant="ghost"
          action="resolve"
          perm={note.perm}
          onPress={() => onResolve(note, !note.resolved)}
        >
          {note.resolved ? "Reopen" : "Resolve"}
        </ActionButton>
      </div>
    </li>
  );
}
