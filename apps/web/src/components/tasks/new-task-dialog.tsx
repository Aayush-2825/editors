"use client";

import * as React from "react";
import type { TaskPriority } from "@repo/shared";
import { Field, FormDialog, Input, Select, Textarea, useToast } from "@/components/ui";
import { api, type WorkflowStatusRow, type WorkspaceMemberRow } from "@/lib/api-client";
import { endOfDay } from "@/lib/hierarchy";

export const PRIORITIES: { value: TaskPriority; label: string }[] = [
  { value: "urgent", label: "Urgent" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];

export interface NewTaskDialogProps {
  projectId: string;
  statuses: WorkflowStatusRow[];
  /** The column whose + was used. */
  statusId?: string;
  /** Who may get it; empty for someone who may not assign. */
  people: WorkspaceMemberRow[];
  onCreated: () => Promise<unknown>;
  onClose: () => void;
}

export function NewTaskDialog({ projectId, statuses, statusId, people, onCreated, onClose }: NewTaskDialogProps) {
  const { push } = useToast();
  const first = statuses.find((status) => status.isDefault) ?? statuses[0];
  const [fields, setFields] = React.useState({
    title: "",
    statusId: statusId ?? first?.id ?? "",
    priority: "medium",
    assigneeId: "",
    due: "",
    description: "",
  });
  const bind = (field: keyof typeof fields) => ({
    value: fields[field],
    onChange: (event: { target: { value: string } }) => setFields((current) => ({ ...current, [field]: event.target.value })),
  });

  return (
    <FormDialog
      title="New task"
      submitLabel="Create task"
      ready={fields.title.trim() !== ""}
      failure="Could not create task."
      onClose={onClose}
      onSubmit={async () => {
        await api.createTask({
          projectId,
          title: fields.title.trim(),
          description: fields.description.trim() || null,
          statusId: fields.statusId || undefined,
          assigneeId: fields.assigneeId || null,
          priority: fields.priority as TaskPriority,
          dueAt: endOfDay(fields.due),
        });
        push({ message: "Task created.", tone: "success" });
        void onCreated();
      }}
    >
      <Field label="Title">{(id) => <Input flat id={id} maxLength={200} required autoComplete="off" {...bind("title")} />}</Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Status">
          {(id) => (
            <Select id={id} {...bind("statusId")}>
              {statuses.map((status) => (
                <option key={status.id} value={status.id}>
                  {status.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Priority">
          {(id) => (
            <Select id={id} {...bind("priority")}>
              {PRIORITIES.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {people.length > 0 ? (
          <Field label="Assignee">
            {(id) => (
              <Select id={id} {...bind("assigneeId")}>
                <option value="">Unassigned</option>
                {people.map(({ userId, name }) => (
                  <option key={userId} value={userId}>
                    {name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label="Deadline">{(id) => <Input flat id={id} type="date" {...bind("due")} />}</Field>
      </div>
      <Field label="Brief or notes">{(id) => <Textarea id={id} maxLength={10_000} {...bind("description")} />}</Field>
    </FormDialog>
  );
}
