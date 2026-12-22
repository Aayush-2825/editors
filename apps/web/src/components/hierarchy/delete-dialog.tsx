"use client";

import * as React from "react";
import { Button, Dialog, DialogContent, Input, Label } from "@/components/ui";
import type { HierarchyContainerRow, HierarchyProjectRow } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";

export interface DeleteDialogProps {
  node: HierarchyContainerRow | HierarchyProjectRow;
  onDelete: () => Promise<unknown>;
  onClose: () => void;
}

/** A folder must be empty. A project goes for good with what is in it, so its name has to be typed. */
export function DeleteDialog({ node, onDelete, onClose }: DeleteDialogProps) {
  const id = React.useId();
  const [typed, setTyped] = React.useState("");
  const [deleting, setDeleting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const isProject = node.nodeType === "production";
  const isFull = !isProject && node.counts.containers + node.counts.projects > 0;

  const remove = async (event: React.FormEvent) => {
    event.preventDefault();
    if (deleting || isFull || (isProject && typed.trim() !== node.name)) return;
    setDeleting(true);
    setError(null);
    try {
      await onDelete();
      onClose();
    } catch (failure) {
      setError(errorCopy(failure));
      setDeleting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        flat
        title={`Delete ${node.name}?`}
        description={
          isProject
            ? "Its videos, raw files and tasks are deleted with it. This cannot be undone."
            : isFull
              ? "Move or delete what is inside first."
              : "The folder is empty. No project is deleted."
        }
      >
        <form onSubmit={remove} className="flex flex-col gap-4">
          {isProject ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor={id}>{`Type ${node.name} to confirm`}</Label>
              <Input flat id={id} value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
            </div>
          ) : null}
          {error === null ? null : (
            <p role="alert" className="text-body-sm text-status-urgent-fg">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button flat variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              flat
              variant="destructive"
              type="submit"
              loading={deleting}
              inert={isProject && typed.trim() !== node.name}
              disabledReason={isFull ? "Move or delete what is inside first." : undefined}
            >
              {isProject ? "Delete project" : "Delete folder"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
