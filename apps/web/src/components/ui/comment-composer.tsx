"use client";

/**
 * DESIGN_SYSTEM 6.4. Presentational: it owns the draft, the pin and the
 * audience, and the caller keys it by deliverable so the audience never carries
 * over to another one.
 */
import * as React from "react";
import { PinIcon, PinOffIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { Button } from "./button";
import { FieldError } from "./form-dialog";
import { IconButton } from "./icon-button";
import { MentionTextarea, useMentions } from "./mention-textarea";
import { SegmentedControl } from "./segmented-control";
import type { MentionSubject } from "@/lib/mentions";

export type CommentAudienceChoice = "internal" | "client";

export interface CommentDraft {
  body: string;
  /** Null for a general note or a reply. */
  frame: number | null;
  visibility?: CommentAudienceChoice;
  parentId?: string;
  /** Ids of the people the words name. */
  mentions?: string[];
}

export interface CommentComposerProps {
  /** The playhead. */
  frame: number;
  timecode: (frame: number) => string;
  /** Staff who may address the client. Everyone else gets no control and sends no audience. */
  canChooseAudience: boolean;
  replyTo?: { id: string; audience: CommentAudienceChoice } | null;
  onCancelReply?: () => void;
  /** Resolves false when the note was not saved, or why, to be said here; either way the text is kept. */
  onPost: (draft: CommentDraft) => Promise<boolean | string>;
  /** What the note is on, so that people can be named in it. */
  mentionIn?: MentionSubject;
  /** Pause the player. */
  onFocus?: () => void;
  disabledReason?: string;
  textareaRef?: React.Ref<HTMLTextAreaElement>;
  initialAudience?: CommentAudienceChoice;
  onAudienceChange?: (audience: CommentAudienceChoice) => void;
}

const AUDIENCES = [
  { value: "internal", label: "Team only" },
  { value: "client", label: "Client can see" },
] as const;

export function CommentComposer({
  frame,
  timecode,
  canChooseAudience,
  replyTo,
  onCancelReply,
  onPost,
  onFocus,
  disabledReason,
  textareaRef,
  initialAudience = "internal",
  onAudienceChange,
  mentionIn,
}: CommentComposerProps) {
  const [body, setBody] = React.useState("");
  const [pinned, setPinned] = React.useState(true);
  const [frozen, setFrozen] = React.useState<number | null>(null);
  const [audience, setAudience] = React.useState<CommentAudienceChoice>(initialAudience);
  const [busy, setBusy] = React.useState(false);
  /** Somebody tried to post nothing. */
  const [isRefused, setIsRefused] = React.useState(false);
  const [refusal, setRefusal] = React.useState<string | null>(null);
  const mentions = useMentions();
  const errorId = React.useId();
  const error = isRefused && !body.trim() ? (replyTo ? "Write a reply first." : "Write a note first.") : refusal;
  const shown = frozen ?? frame;
  const toClient = canChooseAudience && !replyTo && audience === "client";

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = body.trim();
    if (busy || disabledReason) return;
    setIsRefused(!text);
    if (!text) {
      event.currentTarget.querySelector("textarea")?.focus();
      return;
    }
    setBusy(true);
    setRefusal(null);
    const ids = mentions.ids(text);
    const named = ids.length ? { mentions: ids } : {};
    const saved = await onPost(
      replyTo
        ? { body: text, frame: null, parentId: replyTo.id, ...named }
        : { body: text, frame: pinned ? shown : null, ...(canChooseAudience ? { visibility: audience } : {}), ...named },
    );
    setBusy(false);
    if (typeof saved === "string") setRefusal(saved);
    if (saved !== true) return;
    mentions.clear();
    setBody("");
    setFrozen(null);
  };

  return (
    <form
      onSubmit={submit}
      className={cn("flex flex-col gap-2 border-t pt-3", toClient ? "border-status-info" : "border-subtle")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {replyTo ? (
          <span className="flex items-center gap-2 text-caption text-fg-secondary">
            {`Replying in ${replyTo.audience === "client" ? "Client" : "Team"} thread`}
            <IconButton label="Cancel reply" icon={<XIcon strokeWidth={ICON_STROKE} />} onClick={onCancelReply} />
          </span>
        ) : (
          <Button flat size="sm" variant="secondary" aria-pressed={pinned} onClick={() => setPinned((on) => !on)}>
            {pinned ? (
              <PinIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-3.5" />
            ) : (
              <PinOffIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-3.5" />
            )}
            <span className="font-mono text-mono">{pinned ? `@ ${timecode(shown)}` : "General note"}</span>
          </Button>
        )}
        {canChooseAudience && !replyTo ? (
          <SegmentedControl
            aria-label="Who can see this note"
            options={AUDIENCES}
            value={audience}
            onChange={(next) => {
              setAudience(next);
              // The refusal was about who would read it.
              setRefusal(null);
              onAudienceChange?.(next);
            }}
          />
        ) : null}
      </div>
      <MentionTextarea
        ref={textareaRef}
        value={body}
        mentions={mentions}
        subject={mentionIn}
        audience={replyTo ? replyTo.audience : canChooseAudience ? audience : "internal"}
        rows={2}
        aria-label={replyTo ? "Reply" : "Note"}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        placeholder="Frame-specific feedback..."
        maxLength={4000}
        onValueChange={(next) => {
          setBody(next);
          setRefusal(null);
        }}
        onFocus={() => {
          setFrozen((current) => current ?? frame);
          onFocus?.();
        }}
        onBlur={() => {
          // An empty box lets the pin follow the playhead again.
          if (!body.trim()) setFrozen(null);
        }}
        className={toClient ? "border-status-info" : undefined}
      />
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
      <div className="flex items-center justify-between gap-2">
        <span className="text-caption text-status-info-fg">{toClient ? "Visible to client" : ""}</span>
        <Button
          flat
          type="submit"
          size="sm"
          variant="secondary"
          loading={busy}
          disabledReason={disabledReason}
        >
          {replyTo ? "Post reply" : toClient ? "Post to client" : "Post note"}
        </Button>
      </div>
    </form>
  );
}
