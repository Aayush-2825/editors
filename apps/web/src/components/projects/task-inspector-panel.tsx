"use client";

import * as React from "react";
import { Trash2Icon, XIcon } from "lucide-react";
import type { TaskPriority } from "@repo/shared";
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@repo/ui";
import type {
  WorkflowStatusRow,
  WorkspaceMemberRow,
  WorkspaceTaskRow,
} from "@/lib/api-client";

export interface TaskInspectorPanelProps {
  task: WorkspaceTaskRow;
  statuses: WorkflowStatusRow[];
  members: WorkspaceMemberRow[];
  onClose: () => void;
  onUpdate: (
    taskId: string,
    patch: {
      title?: string;
      description?: string | null;
      statusId?: string;
      assigneeId?: string | null;
      priority?: TaskPriority;
      dueAt?: string | null;
    },
  ) => Promise<void>;
  onDelete: (taskId: string) => Promise<void>;
}

export function TaskInspectorPanel({
  task,
  statuses,
  members,
  onClose,
  onUpdate,
  onDelete,
}: TaskInspectorPanelProps) {
  const [title, setTitle] = React.useState(task.title);
  const [description, setDescription] = React.useState(task.description ?? "");
  const [saving, setSaving] = React.useState(false);
  // What the server says may be done with this task (Invariant 11).
  const can = task._perm?.actions ?? [];
  const readOnly = !can.includes("update");
  const canAssign = can.includes("assign");

  const internalMembers = React.useMemo(
    () => members.filter((m) => m.role !== "client_reviewer"),
    [members],
  );

  const dueDateValue = task.dueAt ? task.dueAt.slice(0, 10) : "";

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || saving || readOnly) return;
    setSaving(true);
    try {
      await onUpdate(task.id, {
        title: title.trim(),
        description: description.trim() || null,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full flex-col justify-between p-4">
      <div className="space-y-5">
        <div className="flex items-start justify-between gap-2 border-b border-border pb-3">
          <div className="min-w-0">
            <span className="block font-mono text-xs text-muted-foreground">
              {task.projectName}
            </span>
            <h2 className="mt-1 truncate text-base font-medium text-foreground">
              {task.title}
            </h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-9 shrink-0"
            onClick={onClose}
            aria-label="Close inspector"
          >
            <XIcon className="size-4" />
          </Button>
        </div>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="insp-status">Status</Label>
            <Select
              value={task.statusId}
              disabled={readOnly}
              onValueChange={(statusId) => {
                void onUpdate(task.id, { statusId });
              }}
            >
              <SelectTrigger id="insp-status" className="min-h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {statuses.map((st) => (
                  <SelectItem key={st.id} value={st.id}>
                    <span className="flex items-center gap-2">
                      <span
                        className="inline-block size-2 rounded-full"
                        style={{ backgroundColor: st.color }}
                      />
                      {st.label}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="insp-assignee">Assignee</Label>
            <Select
              value={task.assigneeId ?? "unassigned"}
              disabled={readOnly || !canAssign}
              onValueChange={(value) => {
                void onUpdate(task.id, {
                  assigneeId: value === "unassigned" ? null : value,
                });
              }}
            >
              <SelectTrigger id="insp-assignee" className="min-h-11">
                <SelectValue placeholder="Unassigned" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="unassigned">Unassigned</SelectItem>
                {internalMembers.map((member) => (
                  <SelectItem key={member.userId} value={member.userId}>
                    {member.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="insp-priority">Priority</Label>
              <Select
                value={task.priority}
                disabled={readOnly}
                onValueChange={(priority) => {
                  void onUpdate(task.id, { priority: priority as TaskPriority });
                }}
              >
                <SelectTrigger id="insp-priority" className="min-h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="low">Low</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="urgent">Urgent</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="insp-due">Deadline</Label>
              <Input
                id="insp-due"
                type="date"
                disabled={readOnly}
                value={dueDateValue}
                onChange={(e) => {
                  const val = e.target.value;
                  void onUpdate(task.id, {
                    dueAt: val ? new Date(`${val}T23:59:59Z`).toISOString() : null,
                  });
                }}
                className="min-h-11 font-mono text-xs"
              />
            </div>
          </div>

          <form onSubmit={handleSaveDetails} className="space-y-3 border-t border-border pt-4">
            <div className="space-y-1.5">
              <Label htmlFor="insp-title">Title</Label>
              <Input
                id="insp-title"
                disabled={readOnly}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="min-h-11"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="insp-desc">Brief / notes</Label>
              <textarea
                id="insp-desc"
                disabled={readOnly}
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Cut notes, timecode refs, or delivery specs"
                className="w-full rounded-md border border-border bg-input px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>

            {!readOnly ? (
              <Button
                type="submit"
                variant="secondary"
                className="min-h-11 w-full"
                disabled={saving}
              >
                {saving ? "Saving..." : "Save notes"}
              </Button>
            ) : null}
          </form>
        </div>
      </div>

      {can.includes("delete") ? (
        <div className="border-t border-border pt-4">
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 w-full justify-start gap-2 text-muted-foreground hover:text-destructive"
            onClick={() => {
              void onDelete(task.id);
            }}
          >
            <Trash2Icon className="size-4" />
            Delete task
          </Button>
        </div>
      ) : null}
    </div>
  );
}
