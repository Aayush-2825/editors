"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useHierarchy } from "@/components/hierarchy/hierarchy-context";
import { Field, FormDialog, Input, Select, Textarea } from "@/components/ui";
import { api, type Perm } from "@/lib/api-client";
import { useUploadQueue } from "@/components/uploads/uploads-provider";
import { readPicked } from "@/lib/folder-drop";
import { endOfDay } from "@/lib/hierarchy";
import { locked, offers } from "@/lib/perm";
import { fetchAllMembers, MEMBERS_CUT } from "@/lib/use-cursor-list";
import { useEditedUrl, useVideoChange, useVideoGroups } from "./use-edited";
import { nameOfFile, useVideoUpload } from "./use-video-upload";

/**
 * A new video, the one way to add one. Without a file it is planned: a name, and a task to make
 * it. One file with nothing but a name is uploaded as that video. One file with more is planned,
 * and then uploaded as its first version. Several files are a video each, named after them.
 */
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
  const [files, setFiles] = React.useState<File[]>([]);
  const uploads = useUploadQueue();
  const upload = useVideoUpload(projectId, perm, null);
  const mayUpload = offers(perm, "upload") && !locked(perm, "upload");
  const many = files.length > 1;
  const bind = (field: keyof typeof fields) => ({
    value: fields[field],
    onChange: (event: { target: { value: string } }) => setFields((current) => ({ ...current, [field]: event.target.value })),
  });

  return (
    <FormDialog
      title="New video"
      submitLabel={many ? `Upload ${files.length} videos` : "Create video"}
      ready={many || fields.name.trim() !== ""}
      failure="Could not create the video."
      onClose={onClose}
      onSubmit={async () => {
        const name = fields.name.trim();
        const group = fields.group.trim() || null;
        const description = fields.description.trim() || null;
        const assigneeId = fields.assigneeId || null;
        const [file] = files;
        // The plain upload, which also offers a video that the file seems to be a new cut of.
        if (many) return upload(readPicked(files), undefined, group);
        if (file && !description && !assigneeId && !fields.due) return upload(readPicked(files), name, group);
        let planned: { deliverableId: string } | undefined;
        await change(async () => {
          planned = await api.planVideo(projectId, { name, description, assigneeId, dueAt: endOfDay(fields.due), group }, key);
        }, "Video created.");
        if (file && planned) {
          const { deliverableId } = planned;
          uploads?.add([{ file, place: name, target: () => ({ intent: "new_version", projectId, targetDeliverableId: deliverableId }) }]);
        }
      }}
    >
      {mayUpload ? (
        <Field label="Video files (optional)">
          {(id) => (
            <Input
              flat
              id={id}
              type="file"
              accept="video/*"
              multiple
              onChange={(event) => {
                const picked = [...(event.target.files ?? [])];
                setFiles(picked);
                if (picked.length === 1) setFields((now) => ({ ...now, name: now.name || nameOfFile(picked[0]!) }));
              }}
            />
          )}
        </Field>
      ) : null}
      {many ? <p className="text-body-sm text-fg-secondary">Each file becomes a video named after it. Only the group applies to them.</p> : null}
      {many ? null : <Field label="Name">{(id) => <Input flat id={id} maxLength={200} required autoComplete="off" {...bind("name")} />}</Field>}
      {many ? null : <Field label="Description">{(id) => <Textarea id={id} maxLength={10_000} {...bind("description")} />}</Field>}
      {canAssign && !many ? (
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
        {many ? null : <Field label="Deadline">{(id) => <Input flat id={id} type="date" {...bind("due")} />}</Field>}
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
