"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, ErrorState, SectionHeader, SkeletonRows } from "@/components/ui";
import { MentionText } from "@/components/ui/mention-text";
import { MentionTextarea, useMentions } from "@/components/ui/mention-textarea";
import { errorCopy } from "@/lib/reason-copy";
import { since } from "@/lib/since";
import { addTaskComment, fetchTaskComments, type TaskComment } from "./inspector-api";

const nameOf = ({ author }: TaskComment) => author.name ?? "Someone";

/** The team's comments on a task. Whoever of the team sees the task may write one; clients never see them. */
export function TaskComments({ taskId, readOnly }: { taskId: string; /** Why nothing can be written now. */ readOnly?: string }) {
  const client = useQueryClient();
  const headingId = React.useId();
  const queryKey = ["task-comments", taskId];
  const { data, error, refetch } = useQuery({ queryKey, queryFn: ({ signal }) => fetchTaskComments(taskId, signal), staleTime: 0 });
  const comments = data?.items ?? [];
  const post = async (body: string, mentions: string[], parentId?: string) => {
    await addTaskComment(taskId, { body, ...(parentId ? { parentId } : {}), ...(mentions.length ? { mentions } : {}) });
    void client.invalidateQueries({ queryKey });
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <SectionHeader id={headingId} level={3} title="Comments" count={data ? comments.length : undefined} />
      {error && !data ? (
        <ErrorState flat message={errorCopy(error, "Could not load the comments.")} onRetry={() => void refetch()} />
      ) : !data ? (
        <SkeletonRows />
      ) : comments.length === 0 ? (
        <p className="text-body-sm text-fg-secondary">No comments yet. Only the team sees them.</p>
      ) : (
        <ul aria-label="Comments" className="divide-y divide-subtle">
          {comments
            .filter(({ parentId }) => parentId === null)
            .map((comment) => (
              <Thread
                key={comment.id}
                comment={comment}
                answers={comments.filter(({ parentId }) => parentId === comment.id)}
                taskId={taskId}
                onAnswer={readOnly ? undefined : (body, mentions) => post(body, mentions, comment.id)}
              />
            ))}
        </ul>
      )}
      <Composer taskId={taskId} label="Comment" placeholder="Comment for the team" submitLabel="Post comment" readOnly={readOnly} onPost={post} />
    </section>
  );
}

interface ThreadProps {
  taskId: string;
  comment: TaskComment;
  answers: TaskComment[];
  /** Left out where nothing can be written. */
  onAnswer?: (body: string, mentions: string[]) => Promise<void>;
}

function Thread({ taskId, comment, answers, onAnswer }: ThreadProps) {
  const [isAnswering, setAnswering] = React.useState(false);
  const reply = React.useRef<HTMLButtonElement>(null);
  const to = `Reply to ${nameOf(comment)}`;
  // The box goes with the focus in it.
  const close = () => {
    setAnswering(false);
    reply.current?.focus();
  };
  return (
    <li className="flex flex-col gap-2 py-3">
      <Words comment={comment} />
      {answers.length > 0 ? (
        <ul aria-label={`Answers to ${nameOf(comment)}`} className="flex flex-col gap-2 border-l border-subtle pl-3">
          {answers.map((answer) => (
            <li key={answer.id}>
              <Words comment={answer} />
            </li>
          ))}
        </ul>
      ) : null}
      {onAnswer ? (
        <div>
          <Button ref={reply} flat size="sm" variant="ghost" aria-label={to} aria-expanded={isAnswering} onClick={() => setAnswering(true)}>
            Reply
          </Button>
        </div>
      ) : null}
      {onAnswer && isAnswering ? (
        <Composer
          taskId={taskId}
          label={to}
          placeholder={to}
          submitLabel="Post reply"
          onCancel={close}
          onPost={async (body, mentions) => {
            await onAnswer(body, mentions);
            close();
          }}
        />
      ) : null}
    </li>
  );
}

function Words({ comment }: { comment: TaskComment }) {
  return (
    <div className="min-w-0">
      <p className="text-caption text-fg-muted">
        <span className="font-semibold text-fg-strong">{nameOf(comment)}</span>{" "}
        <time dateTime={comment.createdAt}>{since(comment.createdAt)} ago</time>
      </p>
      <p className="text-body-sm break-words whitespace-pre-wrap text-fg-primary">
        <MentionText text={comment.plainText ?? ""} mentions={comment.mentions} />
      </p>
    </div>
  );
}

interface ComposerProps {
  taskId: string;
  label: string;
  placeholder: string;
  submitLabel: string;
  readOnly?: string;
  /** For a box that was opened, which takes the focus and can be put away. */
  onCancel?: () => void;
  /** Rejects with why it was not taken; the words stay. */
  onPost: (body: string, mentions: string[]) => Promise<void>;
}

function Composer({ taskId, label, placeholder, submitLabel, readOnly, onCancel, onPost }: ComposerProps) {
  const [body, setBody] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const mentions = useMentions();
  const isReady = body.trim() !== "";

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!isReady || sending || readOnly) return;
    setSending(true);
    setError(null);
    try {
      await onPost(body.trim(), mentions.ids(body));
      setBody("");
      mentions.clear();
    } catch (reason) {
      setError(errorCopy(reason, "Could not post the comment. Try again."));
    }
    setSending(false);
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <MentionTextarea
        rows={2}
        maxLength={4000}
        autoFocus={onCancel !== undefined}
        aria-label={label}
        placeholder={placeholder}
        readOnly={readOnly !== undefined}
        value={body}
        mentions={mentions}
        subject={{ kind: "task", id: taskId }}
        onValueChange={setBody}
      />
      {error === null ? null : (
        <p role="alert" className="text-body-sm text-status-urgent-fg">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button flat size="sm" type="submit" variant="secondary" loading={sending} inert={!isReady} disabledReason={readOnly}>
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button flat size="sm" variant="ghost" onClick={onCancel}>
            Cancel reply
          </Button>
        ) : null}
      </div>
    </form>
  );
}
