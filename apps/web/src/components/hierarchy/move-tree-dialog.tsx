"use client";

import * as React from "react";
import { Button, Dialog, DialogContent, Tree, type TreeNode } from "@/components/ui";
import { errorCopy } from "@/lib/reason-copy";

export interface MoveTreeDialogProps {
  title: string;
  description: string;
  /** Only places that can take it. */
  nodes: readonly TreeNode[];
  open: ReadonlySet<string>;
  onOpenChange: (open: ReadonlySet<string>) => void;
  /** Where it is now. */
  here: string;
  /** What else there is to know about a place. */
  noteOf?: (target: string) => string | null;
  /** Rejects with what went wrong, which is shown here. */
  onMove: (target: string) => Promise<unknown>;
  onClose: () => void;
}

/** "Move to…": what a drag does, for the keyboard. */
export function MoveTreeDialog({ title, description, nodes, open, onOpenChange, here, noteOf, onMove, onClose }: MoveTreeDialogProps) {
  const [target, setTarget] = React.useState(here);
  const [moving, setMoving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const note = target === here ? null : (noteOf?.(target) ?? null);

  const move = async () => {
    setMoving(true);
    setError(null);
    try {
      await onMove(target);
      onClose();
    } catch (failure) {
      setError(errorCopy(failure));
      setMoving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent
        flat
        title={title}
        description={description}
        footer={
          <>
            <Button flat variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              flat
              variant="primary"
              loading={moving}
              disabledReason={target === here ? "It is already here." : undefined}
              onClick={() => void move()}
            >
              Move here
            </Button>
          </>
        }
      >
        <Tree
          aria-label="Folders"
          nodes={nodes}
          expandedIds={open}
          onToggle={(id, expanded) => {
            const next = new Set(open);
            if (expanded) next.add(id);
            else next.delete(id);
            onOpenChange(next);
          }}
          selectedId={target}
          onSelect={(chosen) => setTarget(chosen.id)}
        />
        <p aria-live="polite" className="pt-3 text-body-sm text-fg-secondary empty:hidden">
          {note}
        </p>
        {error === null ? null : (
          <p role="alert" className="pt-3 text-body-sm text-status-urgent-fg">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
