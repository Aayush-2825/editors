"use client";

/** The comments on a publication: the client's and what the team answers them. */
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { ApiClientError } from "@/lib/api-client";
import { canvasApi } from "@/lib/canvas-api";
import type { OutsideCanvasComment } from "@/lib/canvas-wire";
import { useCopy } from "@/lib/use-copy";
import { fetchAll } from "@/lib/use-cursor-list";

const CARD_GONE = "That card is no longer shown. Your text is kept; choose a card, or post it on the whole canvas.";

/** Cards are spoken of from 1. */
const cardName = (ordinal: number) => `card ${ordinal + 1}`;

export function NoteThreads({ comments, onReply }: { comments: readonly (OutsideCanvasComment & { author?: { name: string | null } })[]; onReply?: (id: string) => void }) {
  const roots = comments.filter((note) => !note.parentId);
  const threads = roots.flatMap((root) => [root, ...comments.filter((note) => note.parentId === root.id)]);
  if (threads.length === 0) return <p className="text-body-sm text-fg-muted">No comments yet.</p>;
  return (
    <ul className="flex flex-col divide-y divide-subtle">
      {threads.map((note) => (
        <li key={note.id} className={note.parentId ? "py-2 pl-4" : "py-2"}>
          <p className="text-caption text-fg-muted">{[note.author?.name, note.parentId || note.ordinal === null ? null : cardName(note.ordinal)].filter(Boolean).join(" · ")}</p>
          <p className="whitespace-pre-wrap break-words text-body-sm text-fg-primary">{note.plainText}</p>
          {onReply && !note.parentId ? (
            <Button flat size="sm" variant="ghost" className="min-h-11" onClick={() => onReply(note.id)}>
              Reply
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export interface PublicationNotesProps {
  publicationId: string;
  /** The card new comments hang on, as it is shown now; null: the whole canvas. */
  card: { ordinal: number; cardToken: string } | null;
  /** A card that was chosen is not shown any more. */
  cardGone?: boolean;
  /** The server says the card moved or the publication was replaced: it has to be read again. */
  onStale?: () => Promise<unknown>;
  mayWrite: boolean;
  /** The team answers what was asked; it does not start threads here. */
  repliesOnly?: boolean;
}

export function PublicationNotes({ publicationId, card, cardGone = false, onStale, mayWrite, repliesOnly = false }: PublicationNotesProps) {
  const { push } = useToast();
  const { errorCopy } = useCopy();
  const client = useQueryClient();
  const key = ["canvas-publication", publicationId, "notes"];
  const list = useQuery({
    queryKey: key,
    queryFn: async () => (await fetchAll((page) => canvasApi.publicationNotes(publicationId, page), (page) => page.comments, Number.POSITIVE_INFINITY)).items,
  });
  const [body, setBody] = React.useState("");
  const [replyTo, setReplyTo] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const [moved, setMoved] = React.useState(false);

  if (list.error) return <ErrorState flat message={errorCopy(list.error, "Could not load the comments.")} onRetry={() => void list.refetch()} />;
  if (!list.data) return <SkeletonRows />;
  const writes = mayWrite && (!repliesOnly || replyTo !== null);
  const label = replyTo ? "Reply" : card === null ? "Comment on the canvas" : `Comment on ${cardName(card.ordinal)}`;
  const warning = cardGone ? CARD_GONE : moved ? errorCopy(new ApiClientError(409, "CANVAS_CARD_CHANGED", ""), "") : null;

  const post = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!body.trim() || sending) return;
    setSending(true);
    try {
      await canvasApi.addPublicationNote(publicationId, { body: body.trim(), ...(replyTo ? { parentId: replyTo } : (card ?? { ordinal: null })) });
      setMoved(false);
      setBody("");
      setReplyTo(null);
      await client.invalidateQueries({ queryKey: key });
    } catch (error) {
      const code = error instanceof ApiClientError ? error.code : "";
      // Nothing was saved. What was typed stays; the canvas is read again.
      if (code === "CANVAS_CARD_CHANGED") setMoved(true);
      else push({ message: errorCopy(error, "The comment could not be posted."), tone: "urgent" });
      if (code === "CANVAS_CARD_CHANGED" || code === "PUBLICATION_NOT_FOUND") await onStale?.();
    }
    setSending(false);
  };

  return (
    <section aria-label={repliesOnly ? "Client comments" : "Comments"} className="flex flex-col gap-2">
      {writes ? (
        <form className="flex flex-col gap-2" onSubmit={post}>
          {replyTo ? (
            <Button flat size="sm" variant="ghost" className="min-h-11 self-start" onClick={() => setReplyTo(null)}>
              Cancel reply
            </Button>
          ) : null}
          {warning ? (
            <p role="alert" className="text-body-sm text-status-attention-fg">
              {warning}
            </p>
          ) : null}
          <Textarea aria-label={label} placeholder={label} rows={2} maxLength={2000} value={body} onChange={(event) => setBody(event.target.value)} />
          <Button flat size="sm" type="submit" className="min-h-11 self-end" loading={sending} inert={!body.trim()}>
            Post
          </Button>
        </form>
      ) : null}
      <NoteThreads comments={list.data} onReply={mayWrite ? setReplyTo : undefined} />
    </section>
  );
}
