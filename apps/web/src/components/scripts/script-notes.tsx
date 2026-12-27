"use client";

/** The comments of a script: on the live draft, the team's, and on a published version. */
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { eachScriptBlock, scriptBlockText, type ScriptBlock } from "@repo/shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorState } from "@/components/ui/error-state";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { SkeletonRows } from "@/components/ui/skeleton";
import { MentionText } from "@/components/ui/mention-text";
import { MentionTextarea, useMentions } from "@/components/ui/mention-textarea";
import { useToast } from "@/components/ui/toast";
import { api, ApiClientError, type Perm } from "@/lib/api-client";
import { MENTION_REFUSED, type Mention } from "@/lib/mentions";
import { CopyError, errorCopy } from "@/lib/reason-copy";
import { toVersionNote, type DraftNote, type VersionNote } from "@/lib/script-wire";
import { fetchAll } from "@/lib/use-cursor-list";

/** Said before anything is shown to the client that cannot be taken back. */
export const CLIENT_WARNING = "The client will see this and you can't undo it.";

const when = (at: string) => new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export const blockLabel = (block: ScriptBlock) =>
  (scriptBlockText(block).trim() || String(block.props.title ?? "").trim() || "Block without text").slice(0, 60);

const labelOf = (blocks: readonly ScriptBlock[], id: string | null) => {
  if (!id) return null;
  for (const block of eachScriptBlock(blocks)) if (block.id === id) return blockLabel(block);
  return "A block that is no longer there";
};

const isRefusedName = (error: unknown) => error instanceof ApiClientError && error.code === MENTION_REFUSED;

/** Why a note that names people stayed with the team. The server's words are never shown. */
const staysWithTeam = (mentions: readonly Mention[] | undefined) => {
  const names = (mentions ?? []).map(({ name }) => name).join(", ");
  return `This note names ${names || "someone"}. Someone it names cannot see it as a client note, so it stays with the team.`;
};

function Refusal({ message }: { message: string | null }) {
  return message ? (
    <p role="alert" className="text-body-sm text-status-urgent-fg">
      {message}
    </p>
  ) : null;
}

const SELECT = "min-h-control-flat w-full rounded-control border border-control bg-inset px-2 text-base sm:text-body-sm pointer-coarse:min-h-11";

function Note({
  author,
  at,
  body,
  about,
  mentions: named,
  resolved,
  children,
}: {
  author: string;
  at: string;
  body: string;
  about: React.ReactNode;
  mentions?: readonly Mention[];
  resolved: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 py-3">
      <p className="text-caption text-fg-muted">
        <span className="text-fg-primary">{author}</span>
        {` · ${when(at)}`}
        {resolved ? " · Resolved" : null}
      </p>
      {about ? <p className="truncate text-caption text-fg-muted">{about}</p> : null}
      <p className="whitespace-pre-wrap text-body-sm text-fg-primary">
        <MentionText text={body} mentions={named} />
      </p>
      <div className="flex flex-wrap gap-1 empty:hidden">{children}</div>
    </div>
  );
}

export function DraftNotes({
  scriptId,
  notes,
  blocks,
  selectedBlockId,
  perm,
  onShow,
  refresh,
}: {
  scriptId: string;
  notes: readonly DraftNote[];
  blocks: readonly ScriptBlock[];
  selectedBlockId: string | null;
  perm: Perm;
  onShow: (blockId: string) => void;
  refresh: () => Promise<unknown>;
}) {
  const { push } = useToast();
  const [body, setBody] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [refusal, setRefusal] = React.useState<string | null>(null);
  const mentions = useMentions();
  const mayWrite = perm.actions.includes("comment_internal");

  const run = async (work: () => Promise<unknown>, failure: string) => {
    try {
      await work();
      await refresh();
      return true;
    } catch (error) {
      if (isRefusedName(error)) setRefusal(errorCopy(error));
      else push({ message: errorCopy(error, failure), tone: "urgent" });
      return false;
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-body-sm text-fg-muted">Notes on the draft are for the team only.</p>
      {mayWrite ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!body.trim() || !selectedBlockId || sending) return;
            setSending(true);
            setRefusal(null);
            const ids = mentions.ids(body);
            const post = () => api.createScriptComment(scriptId, selectedBlockId, body.trim(), ...(ids.length ? [ids] : []));
            if (await run(post, "The comment could not be posted.")) {
              setBody("");
              mentions.clear();
            }
            setSending(false);
          }}
        >
          <MentionTextarea
            aria-label="Comment on the selected block"
            rows={2}
            maxLength={2000}
            value={body}
            mentions={mentions}
            subject={{ kind: "script", id: scriptId }}
            onValueChange={(next) => {
              setBody(next);
              setRefusal(null);
            }}
          />
          <Refusal message={refusal} />
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-caption text-fg-muted">
              {selectedBlockId ? `On: ${labelOf(blocks, selectedBlockId)}` : "Click a block in the script to comment on it."}
            </p>
            <Button flat size="sm" type="submit" loading={sending} inert={!body.trim() || !selectedBlockId}>
              Post
            </Button>
          </div>
        </form>
      ) : null}
      {notes.length === 0 ? <p className="text-body-sm text-fg-muted">No comments on the draft.</p> : null}
      <ul className="flex flex-col divide-y divide-subtle">
        {notes.map((note) => (
          <li key={note.id}>
            <Note
              author={note.authorName}
              at={note.createdAt}
              body={note.body}
              mentions={note.mentions}
              about={labelOf(blocks, note.blockId)}
              resolved={note.resolvedAt !== null}
            >
              <Button flat size="sm" variant="ghost" onClick={() => onShow(note.blockId)}>
                Show block
              </Button>
              {mayWrite && !note.resolvedAt ? (
                <Button flat size="sm" variant="ghost" onClick={() => void run(() => api.resolveScriptComment(scriptId, note.id), "It could not be resolved.")}>
                  Resolve
                </Button>
              ) : null}
            </Note>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function VersionNotes({
  versionId,
  content,
  perm,
}: {
  versionId: string;
  content: readonly ScriptBlock[];
  /** The version's `_perm`. */
  perm: Perm;
}) {
  const { push } = useToast();
  const client = useQueryClient();
  const key = ["script-version", versionId, "comments"];
  const list = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { items } = await fetchAll(
        ({ cursor, limit }) => api.listScriptVersionComments(versionId, { cursor, limit }),
        (page) => page.comments,
        Number.POSITIVE_INFINITY,
      );
      return items.map(toVersionNote);
    },
  });
  const [body, setBody] = React.useState("");
  const [blockId, setBlockId] = React.useState("");
  const [replyTo, setReplyTo] = React.useState<VersionNote | null>(null);
  const [forClient, setForClient] = React.useState(false);
  /** A note to show to the client, or `"draft"` for the one being written: asked first. */
  const [confirming, setConfirming] = React.useState<VersionNote | "draft" | null>(null);
  const [sending, setSending] = React.useState(false);
  const [refusal, setRefusal] = React.useState<string | null>(null);
  const mentions = useMentions();

  const mayChoose = perm.actions.includes("comment_client");
  const mayWrite = mayChoose || perm.actions.includes("comment_internal") || perm.actions.includes("comment");
  // A reply is read by whoever reads its thread: the server gives it the first note's audience.
  const toClient = replyTo ? replyTo.audience === "client" : forClient;
  const refresh = () => client.invalidateQueries({ queryKey: key });

  const post = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!body.trim() || sending) return;
    setSending(true);
    setRefusal(null);
    const ids = mentions.ids(body);
    try {
      await api.createScriptVersionComment(versionId, {
        body: body.trim(),
        ...(ids.length ? { mentions: ids } : {}),
        ...(replyTo ? { parentId: replyTo.id } : { blockId: blockId || null }),
        ...(mayChoose && !replyTo ? { visibility: forClient ? "client" : "internal" } : {}),
      });
      setBody("");
      setReplyTo(null);
      setForClient(false);
      mentions.clear();
      await refresh();
    } catch (error) {
      if (isRefusedName(error)) setRefusal(errorCopy(error));
      else push({ message: errorCopy(error, "The comment could not be posted."), tone: "urgent" });
    }
    setSending(false);
  };

  const resolve = async (note: VersionNote) => {
    try {
      await api.setCommentResolved(note.id, !note.resolved);
      await refresh();
    } catch (error) {
      push({ message: errorCopy(error, "It could not be changed."), tone: "urgent" });
    }
  };

  if (list.error) return <ErrorState flat message={errorCopy(list.error, "Could not load the comments.")} onRetry={() => void list.refetch()} />;
  if (!list.data) return <SkeletonRows />;
  const roots = list.data.filter((note) => !note.parentId);
  const threaded = roots.flatMap((root) => [root, ...list.data.filter((note) => note.parentId === root.id)]);

  return (
    <div className="flex flex-col gap-3">
      {mayWrite ? (
        <form className="flex flex-col gap-2" onSubmit={post}>
          {replyTo ? (
            <div className="flex items-center justify-between gap-2">
              <p className="text-caption text-fg-muted">{`Replying to ${replyTo.author}`}</p>
              <Button flat size="sm" variant="ghost" onClick={() => setReplyTo(null)}>
                Cancel reply
              </Button>
            </div>
          ) : (
            <select aria-label="Part of the script" className={SELECT} value={blockId} onChange={(event) => setBlockId(event.target.value)}>
              <option value="">Whole script</option>
              {[...eachScriptBlock(content)].map((block) => (
                <option key={block.id} value={block.id}>
                  {blockLabel(block)}
                </option>
              ))}
            </select>
          )}
          <MentionTextarea
            aria-label="Comment on this version"
            rows={2}
            maxLength={2000}
            value={body}
            mentions={mentions}
            subject={{ kind: "script_version", id: versionId }}
            audience={toClient ? "client" : "internal"}
            onValueChange={(next) => {
              setBody(next);
              setRefusal(null);
            }}
          />
          <Refusal message={refusal} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            {mayChoose && !replyTo ? (
              <label className="flex min-h-11 items-center gap-2 text-body-sm text-fg-primary">
                <Checkbox
                  checked={forClient}
                  onCheckedChange={(next) => {
                    setRefusal(null);
                    if (next === true) setConfirming("draft");
                    else setForClient(false);
                  }}
                />
                Client can see
              </label>
            ) : (
              <span />
            )}
            <Button flat size="sm" type="submit" loading={sending} inert={!body.trim()}>
              {toClient ? "Post to client" : "Post"}
            </Button>
          </div>
          {toClient ? <p className="text-body-sm text-status-attention-fg">{CLIENT_WARNING}</p> : null}
        </form>
      ) : null}
      {threaded.length === 0 ? <p className="text-body-sm text-fg-muted">No comments on this version.</p> : null}
      <ul className="flex flex-col divide-y divide-subtle">
        {threaded.map((note) => (
          <li key={note.id} className={note.parentId ? "pl-4" : undefined}>
            <Note
              author={note.author}
              at={note.createdAt}
              body={note.body}
              mentions={note.mentions}
              about={[note.audience === "client" ? "Client can see" : "Team only", note.parentId ? null : labelOf(content, note.blockId)]
                .filter(Boolean)
                .join(" · ")}
              resolved={note.resolved}
            >
              {mayWrite && !note.parentId ? (
                <Button flat size="sm" variant="ghost" onClick={() => setReplyTo(note)}>
                  Reply
                </Button>
              ) : null}
              {note.perm?.actions.includes("resolve") && !note.parentId ? (
                <Button flat size="sm" variant="ghost" onClick={() => void resolve(note)}>
                  {note.resolved ? "Reopen" : "Resolve"}
                </Button>
              ) : null}
              {note.perm?.actions.includes("change_audience") && note.audience === "internal" ? (
                <Button flat size="sm" variant="ghost" onClick={() => setConfirming(note)}>
                  Show to client
                </Button>
              ) : null}
            </Note>
          </li>
        ))}
      </ul>
      {confirming ? (
        <FormDialog
          title="Show this comment to the client?"
          submitLabel="Show to client"
          failure="It could not be shown to the client."
          onClose={() => setConfirming(null)}
          onSubmit={async () => {
            if (confirming === "draft") {
              setForClient(true);
              return;
            }
            try {
              await api.setCommentAudience(confirming.id, "client");
            } catch (error) {
              throw isRefusedName(error) ? new CopyError(staysWithTeam(confirming.mentions)) : error;
            }
            await refresh();
          }}
        >
          <Field label="Before you do">{(id) => <p id={id} className="text-body-sm text-fg-primary">{CLIENT_WARNING}</p>}</Field>
        </FormDialog>
      ) : null}
    </div>
  );
}
