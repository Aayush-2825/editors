"use client";

/** One card beside the board: where what it points at lives, a note's words, and the team's comments on it. */
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CanvasItemWire } from "@repo/shared";
import { KIND_LABEL, NOT_AVAILABLE } from "@/components/canvas/navigation";
import type { CanvasItem } from "@/components/canvas/types";
import { Button, flatButtonVariants } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { canvasApi } from "@/lib/canvas-api";
import { errorCopy } from "@/lib/reason-copy";
import { fetchAll } from "@/lib/use-cursor-list";
import { useKept, type Kept } from "@/lib/use-kept";

const NOTE_CHANGED = "Someone changed this note. Your text is kept; save again to put it over theirs.";

/** Where the thing itself is, for those kinds that have a page. */
function pageOf({ kind, ref }: CanvasItemWire, projectId: string) {
  if (!ref) return null;
  if (kind === "task") return `/tasks/${encodeURIComponent(ref.id)}`;
  if (kind === "script" || kind === "script_block") return `/scripts/${encodeURIComponent(ref.id)}`;
  if (kind === "project_file" || kind === "deliverable") return `/projects/${encodeURIComponent(projectId)}`;
  return null;
}

export interface ItemPanelProps {
  projectId: string;
  wire: CanvasItemWire;
  item: CanvasItem;
  mayEdit: boolean;
  mayComment: boolean;
  onSaveNote: (noteText: string, expectedRowVersion: number) => Promise<"ok" | "stale" | "gone" | undefined>;
  /** Where what was typed waits while another card is open. */
  kept?: Kept;
}

export function ItemPanel({ projectId, wire, item, mayEdit, mayComment, onSaveNote, kept }: ItemPanelProps) {
  const href = item.view ? pageOf(wire, projectId) : null;
  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="text-caption text-fg-muted">{item.view ? KIND_LABEL[item.kind] : null}</p>
        <p className="break-words text-body-sm text-fg-primary">{item.view ? (item.kind === "note" ? null : item.view.title) : NOT_AVAILABLE}</p>
        {item.view?.text ? <p className="whitespace-pre-wrap break-words text-body-sm text-fg-secondary">{item.view.text}</p> : null}
        {href ? (
          <Link href={href} className={flatButtonVariants({ variant: "ghost", size: "sm", className: "-ml-2 min-h-11" })}>
            Open it
          </Link>
        ) : null}
      </div>
      {item.kind === "note" ? <NoteText key={wire.id} saved={wire.noteText ?? ""} rowVersion={wire.rowVersion} mayEdit={mayEdit} onSave={onSaveNote} kept={kept} keptAs={`text:${wire.id}`} /> : null}
      <CanvasNotes key={`notes ${wire.id}`} projectId={projectId} itemId={wire.id} mayWrite={mayComment} kept={kept} />
    </div>
  );
}

function NoteText({ saved, rowVersion, mayEdit, onSave, kept, keptAs }: { saved: string; rowVersion: number; mayEdit: boolean; onSave: ItemPanelProps["onSaveNote"]; kept?: Kept; keptAs: string }) {
  // What was typed, once something was: a change from elsewhere does not take it away.
  const [typed, setTyped] = useKept<{ text: string; over: number } | null>(kept, keptAs, null);
  const [changed, setChanged] = React.useState(false);
  if (!mayEdit) return <p className="whitespace-pre-wrap break-words text-body-sm text-fg-primary">{saved}</p>;
  const text = typed?.text ?? saved;
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        // Over the version it was typed over, so that a change since is not written over unseen.
        const status = await onSave(text, typed && typed.over >= 0 ? typed.over : rowVersion);
        setChanged(status === "stale");
        if (status === "ok") setTyped(null);
        // Told of theirs now: saving again puts this over it.
        if (status === "stale") setTyped({ text, over: -1 });
      }}
    >
      <Textarea aria-label="Note text" rows={5} maxLength={4000} value={text} onChange={(event) => setTyped({ text: event.target.value, over: typed && typed.over >= 0 ? typed.over : rowVersion })} />
      {changed ? (
        <p role="alert" className="text-body-sm text-status-attention-fg">
          {NOTE_CHANGED}
        </p>
      ) : null}
      <Button flat size="sm" type="submit" className="min-h-11 self-end" inert={!text.trim()}>
        Save note
      </Button>
    </form>
  );
}

/** The team's comments on the live board: on one card, or with none, on the board. */
export function CanvasNotes({
  projectId,
  itemId,
  mayWrite,
  kept,
  cardName,
}: {
  projectId: string;
  itemId: string | null;
  mayWrite: boolean;
  kept?: Kept;
  /** For the list of the whole board: what to call the card a note is on. */
  cardName?: (itemId: string) => string | undefined;
}) {
  const { push } = useToast();
  const client = useQueryClient();
  const key = ["canvas", projectId, "notes"];
  const list = useQuery({
    queryKey: key,
    queryFn: async () => (await fetchAll((page) => canvasApi.notes(projectId, page), (page) => page.comments, Number.POSITIVE_INFINITY)).items,
  });
  const [body, setBody] = useKept(kept, `comment:${itemId ?? "canvas"}`, "");
  const [sending, setSending] = React.useState(false);

  if (list.error) return <ErrorState flat message={errorCopy(list.error, "Could not load the comments.")} onRetry={() => void list.refetch()} />;
  if (!list.data) return <SkeletonRows />;
  const roots = list.data.filter((note) => !note.parentId && (itemId === null || note.itemId === itemId));
  const threads = roots.flatMap((root) => [root, ...list.data.filter((note) => note.parentId === root.id)]);

  const post = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!body.trim() || sending) return;
    setSending(true);
    try {
      await canvasApi.addNote(projectId, { body: body.trim(), itemId });
      setBody("");
      await client.invalidateQueries({ queryKey: key });
    } catch (error) {
      push({ message: errorCopy(error, "The comment could not be posted."), tone: "urgent" });
    }
    setSending(false);
  };

  return (
    <section aria-label="Comments" className="flex flex-col gap-2">
      <p className="text-body-sm text-fg-muted">Comments on the canvas are for the team only.</p>
      {mayWrite ? (
        <form className="flex flex-col gap-2" onSubmit={post}>
          <Textarea aria-label={itemId ? "Comment on this card" : "Comment on the canvas"} rows={2} maxLength={2000} value={body} onChange={(event) => setBody(event.target.value)} />
          <Button flat size="sm" type="submit" className="min-h-11 self-end" loading={sending} inert={!body.trim()}>
            Post
          </Button>
        </form>
      ) : null}
      {threads.length === 0 ? <p className="text-body-sm text-fg-muted">No comments yet.</p> : null}
      <ul className="flex flex-col divide-y divide-subtle">
        {threads.map((note) => (
          <li key={note.id} className={note.parentId ? "py-2 pl-4" : "py-2"}>
            <p className="text-caption text-fg-muted">
              {`${note.author?.name ?? "Someone"}${itemId === null && note.itemId && !note.parentId ? ` · on ${cardName?.(note.itemId) ?? "a card"}` : ""}`}
            </p>
            <p className="whitespace-pre-wrap break-words text-body-sm text-fg-primary">{note.plainText}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
