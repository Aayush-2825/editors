"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useHierarchy } from "@/components/hierarchy/hierarchy-context";
import { Field, FormDialog, Input, Select, Textarea } from "@/components/ui";
import { api, type Perm } from "@/lib/api-client";
import { endOfDay } from "@/lib/hierarchy";
import { fetchAllMembers, MEMBERS_CUT } from "@/lib/use-cursor-list";
import { useEditedUrl, useVideoChange, useVideoGroups } from "./use-edited";

/** Plans a video: a name, and a task to make it. The first cut goes into it later. */
export function NewVideoDialog({ projectId, perm, onClose }: { projectId: string; perm: Perm; onClose: () => void }) {
  const [url] = useEditedUrl();
  const groups = useVideoGroups(projectId);
  const { change } = useVideoChange(projectId);
  const canAssign = (useHierarchy().perm?.actions.includes("view_team") ?? false) && perm.actions.includes("assign");
  const members = useQuery({ queryKey: ["members", "all"], queryFn: fetchAllMembers, enabled: canAssign });
  const [fields, setFields] = React.useState({ name: "", description: "", assigneeId: "", due: "", group: url.group ?? "" });
  // One per dialog, so that a retry after a lost answer plans no second video.
  const [key] = React.useState(() => crypto.randomUUID());
  const listId = React.useId();
  const bind = (field: keyof typeof fields) => ({
    value: fields[field],
    onChange: (event: { target: { value: string } }) => setFields((current) => ({ ...current, [field]: event.target.value })),
  });

  return (
    <FormDialog
      title="New video"
      submitLabel="Create video"
      ready={fields.name.trim() !== ""}
      failure="Could not create the video."
      onClose={onClose}
      onSubmit={() =>
        change(
          () =>
            api.planVideo(
              projectId,
              {
                name: fields.name.trim(),
                description: fields.description.trim() || null,
                assigneeId: fields.assigneeId || null,
                dueAt: endOfDay(fields.due),
                group: fields.group.trim() || null,
              },
              key,
            ),
          "Video created.",
        )
      }
    >
      <Field label="Name">{(id) => <Input flat id={id} maxLength={200} required autoComplete="off" {...bind("name")} />}</Field>
      <Field label="Description">{(id) => <Textarea id={id} maxLength={10_000} {...bind("description")} />}</Field>
      {canAssign ? (
        <Field label="Editor">
          {(id) => (
            <Select id={id} {...bind("assigneeId")}>
              <option value="">Nobody yet</option>
              {members.data?.items
                .filter((member) => member.role !== "client_reviewer")
                .map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
      ) : null}
      {members.data?.truncated ? <p className="text-caption text-fg-muted">{MEMBERS_CUT}</p> : null}
      <div className="grid grid-cols-2 gap-4">
        <Field label="Deadline">{(id) => <Input flat id={id} type="date" {...bind("due")} />}</Field>
        <Field label="Group (optional)">
          {(id) => <Input flat id={id} maxLength={120} autoComplete="off" list={listId} {...bind("group")} />}
        </Field>
      </div>
      <datalist id={listId}>
        {groups.names.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </FormDialog>
  );
}
