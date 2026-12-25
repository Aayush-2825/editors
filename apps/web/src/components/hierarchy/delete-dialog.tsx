"use client";

import * as React from "react";
import { PURGE_AFTER_DAYS } from "@repo/shared";
import { Field, FormDialog, Input } from "@/components/ui";
import type { HierarchyContainerRow, HierarchyProjectRow } from "@/lib/api-client";

const FULL = "Move or delete what is inside first.";

export interface DeleteDialogProps {
  node: HierarchyContainerRow | HierarchyProjectRow;
  onDelete: () => Promise<unknown>;
  onClose: () => void;
}

/** A folder must be empty. A project goes with all that is in it, so its name has to be typed. */
export function DeleteDialog({ node, onDelete, onClose }: DeleteDialogProps) {
  const [typed, setTyped] = React.useState("");
  if (node.nodeType === "container") {
    const isFull = node.counts.containers + node.counts.projects > 0;
    return (
      <FormDialog
        title={`Delete ${node.name}?`}
        description={isFull ? FULL : "The folder is empty. No project is deleted."}
        submitLabel="Delete folder"
        destructive
        disabledReason={isFull ? FULL : undefined}
        onSubmit={onDelete}
        onClose={onClose}
      />
    );
  }
  return (
    <FormDialog
      title={`Delete ${node.name}?`}
      description={`Its videos, raw files and tasks are deleted with it. You can restore it from Recently deleted in Settings for ${PURGE_AFTER_DAYS} days.`}
      submitLabel="Delete project"
      destructive
      ready={typed.trim() === node.name}
      onSubmit={onDelete}
      onClose={onClose}
    >
      <Field label={`Type ${node.name} to confirm`}>
        {(id) => <Input flat id={id} value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />}
      </Field>
    </FormDialog>
  );
}
