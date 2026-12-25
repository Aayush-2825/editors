"use client";

import * as React from "react";
import { Trash2Icon, XIcon } from "lucide-react";
import type { TaskPriority } from "@repo/shared";
import { Button, Field, FormDialog, IconButton, InlineLabel, InlineSelect, Input, Textarea } from "@/components/ui";
import type { WorkflowStatusRow, WorkspaceMemberRow, WorkspaceTaskRow } from "@/lib/api-client";
import { dueText } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { isLocked, locked, offers } from "@/lib/perm";
import { isReopening, refusalOf } from "./board-rules";
import { DeadlineField } from "./deadline-field";
import { PRIORITIES } from "./new-task-dialog";
import { TaskComments } from "./task-comments";
import { TaskFiles } from "./task-files";
import type { TaskPatch } from "./use-tasks";

const NOBODY = "";

export interface TaskInspectorProps {
  task: WorkspaceTaskRow;
  statuses: WorkflowStatusRow[];
  /** Who may get it. */
  people: WorkspaceMemberRow[];
  /** Why nothing can be changed in a workspace that is read-only. */
  readOnly: string;
  onClose: () => void;
  onUpdate: (patch: TaskPatch) => Promise<void>;
  onDelete: () => Promise<void>;
}

/** Why the board would not take it there either; reopening needs a reason, which the board asks for. */
function blockedFor(task: WorkspaceTaskRow, status: WorkflowStatusRow): string | undefined {
  const refusal = refusalOf(task, status);
  if (refusal) return refusal.lane.replace(/\.$/, "");
  return isReopening(task, status) ? "Reopen it on the board" : undefined;
}

/** One task: what it is, and what the server says this person may do with it. Render it keyed by the task. */
export function TaskInspector({ task, statuses, people, readOnly, onClose, onUpdate, onDelete }: TaskInspectorProps) {
  const perm = task._perm;
  const canUpdate = offers(perm, "update");
  const [isDeleting, setIsDeleting] = React.useState(false);
  const reasonFor = (action: string) => (locked(perm, action) ? readOnly : undefined);
  const priority = PRIORITIES.find(({ value }) => value === task.priority)?.label ?? task.priority;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-caption text-fg-muted">{task.projectName}</p>
          <h3 className="text-section break-words text-fg-strong">{task.title}</h3>
        </div>
        <IconButton label="Close task" icon={<XIcon strokeWidth={ICON_STROKE} />} onClick={onClose} />
      </div>

      <div className="flex flex-col gap-1">
        <Line label="Status">
          {canUpdate ? (
            <InlineSelect
              label="Status"
              value={task.statusId}
              placeholder={task.statusLabel}
              options={statuses.map((status) => ({ value: status.id, label: status.label, blocked: blockedFor(task, status) }))}
              onChange={(statusId) => void onUpdate({ statusId })}
              disabledReason={reasonFor("update")}
            />
          ) : (
            <InlineLabel label="Status" text={task.statusLabel} />
          )}
        </Line>
        <Line label="Assignee">
          {canUpdate && offers(perm, "assign") ? (
            <InlineSelect
              label="Assignee"
              person={task.assigneeId !== null}
              value={task.assigneeId ?? NOBODY}
              placeholder={task.assigneeName ?? "Unassigned"}
              options={[{ value: NOBODY, label: "Unassigned" }, ...people.map(({ userId, name }) => ({ value: userId, label: name }))]}
              onChange={(assigneeId) => void onUpdate({ assigneeId: assigneeId === NOBODY ? null : assigneeId })}
              disabledReason={reasonFor("assign")}
            />
          ) : (
            <InlineLabel label="Assignee" text={task.assigneeName ?? "Unassigned"} person={task.assigneeName !== null} />
          )}
        </Line>
        <Line label="Priority">
          {canUpdate ? (
            <InlineSelect<TaskPriority>
              label="Priority"
              value={task.priority}
              options={PRIORITIES}
              onChange={(next) => void onUpdate({ priority: next })}
              disabledReason={reasonFor("update")}
            />
          ) : (
            <InlineLabel label="Priority" text={priority} />
          )}
        </Line>
        <Line label="Deadline">
          {perm?.actions.includes("update") ? (
            <DeadlineField task={task} onSave={onUpdate} />
          ) : (
            <InlineLabel label="Deadline" text={dueText(task.dueAt) ?? "None"} />
          )}
        </Line>
      </div>

      {canUpdate ? (
        <Words task={task} onSave={onUpdate} disabledReason={reasonFor("update")} />
      ) : task.description ? (
        <p className="text-body-sm break-words whitespace-pre-wrap text-fg-primary">{task.description}</p>
      ) : null}

      <TaskFiles task={task} readOnly={readOnly} />
      <TaskComments taskId={task.id} readOnly={isLocked(perm) ? readOnly : undefined} />

      {offers(perm, "delete") ? (
        <div className="border-t border-subtle pt-3">
          <Button flat variant="ghost" onClick={() => setIsDeleting(true)} disabledReason={reasonFor("delete")}>
            <Trash2Icon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4" />
            Delete task
          </Button>
        </div>
      ) : null}
      {isDeleting ? (
        <FormDialog
          title={`Delete ${task.title}?`}
          description="This permanently deletes the task and all its comments. They cannot be restored from Recently deleted. Its videos stay in the project."
          submitLabel="Delete task"
          destructive
          onSubmit={onDelete}
          onClose={() => setIsDeleting(false)}
        />
      ) : null}
    </div>
  );
}

/** The name of a field before its value, for the eye: the control has the name itself. */
function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-control-flat items-center gap-2">
      <span aria-hidden="true" className="w-20 shrink-0 text-body-sm text-fg-secondary">
        {label}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function Words({ task, onSave, disabledReason }: { task: WorkspaceTaskRow; onSave: TaskInspectorProps["onUpdate"]; disabledReason?: string }) {
  const [title, setTitle] = React.useState(task.title);
  const [notes, setNotes] = React.useState(task.description ?? "");
  const [saving, setSaving] = React.useState(false);
  const patch = { title: title.trim(), description: notes.trim() || null };
  const isReady = patch.title !== "" && (patch.title !== task.title || patch.description !== task.description);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!isReady || saving || disabledReason) return;
    setSaving(true);
    await onSave(patch);
    setSaving(false);
  };
  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <Field label="Title">
        {(id) => (
          <Input flat id={id} maxLength={200} readOnly={disabledReason !== undefined} value={title} onChange={(event) => setTitle(event.target.value)} />
        )}
      </Field>
      <Field label="Brief and notes">
        {(id) => (
          <Textarea id={id} rows={4} maxLength={10_000} readOnly={disabledReason !== undefined} value={notes} onChange={(event) => setNotes(event.target.value)} />
        )}
      </Field>
      <div>
        <Button flat type="submit" variant="secondary" loading={saving} inert={!isReady} disabledReason={disabledReason}>
          Save notes
        </Button>
      </div>
    </form>
  );
}
