import * as React from "react";
import { ReplyIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { ActionButton } from "@/components/ui/action-button";
import { Button } from "@/components/ui/button";
import { MentionText } from "@/components/ui/mention-text";
import type { ReviewNote } from "./notes";
import { CodecIcon } from "@/components/icons/codec-icons";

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
      className={cn(
        "relative flex flex-col gap-1.5 px-2 py-3",
        selected && "bg-selected before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent-text",
      )}
    >
      <div className="flex flex-wrap items-center gap-2 text-caption">
        <span className="font-semibold text-fg-strong">{note.author}</span>
        {showAudience ? (
          <span className={note.audience === "client" ? "text-status-info-fg" : "text-fg-secondary"}>
            {note.audience === "client" ? "Client" : "Team"}
          </span>
        ) : null}
        {note.resolved ? (
          <span className="flex items-center gap-1 text-fg-muted">
            <CodecIcon name="status-resolved" className="size-4.5" />
            Resolved
          </span>
        ) : null}
        {note.frame !== null ? (
          <button
            type="button"
            aria-label={`Go to ${timecode(note.frame)}`}
            onClick={() => onOpen(note)}
            className="ml-auto inline-flex items-center rounded-control font-mono text-mono text-fg-secondary tabular-nums hover:text-fg-strong pointer-coarse:min-h-11"
          >
            {timecode(note.frame)}
          </button>
        ) : (
          <span className="ml-auto text-fg-muted">General</span>
        )}
      </div>
      <p className="text-body whitespace-pre-wrap text-fg-primary">
        <MentionText text={note.body} mentions={note.mentions} />
      </p>
      {replies.length ? (
        <ul className="flex flex-col gap-1.5 border-l border-subtle pl-3">
          {replies.map((reply) => (
            <li key={reply.id} className="text-body-sm">
              <span className="font-semibold text-fg-strong">{reply.author}</span>
              <p className="whitespace-pre-wrap text-fg-primary">
                <MentionText text={reply.body} mentions={reply.mentions} />
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center gap-2">
        {onReply ? (
          <Button flat size="sm" variant="ghost" onClick={() => onReply(note)}>
            <ReplyIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-3.5" />
            Reply
          </Button>
        ) : null}
        <ActionButton
          flat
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
