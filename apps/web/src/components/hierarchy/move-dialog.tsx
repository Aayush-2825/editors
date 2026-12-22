"use client";

import * as React from "react";
import { CONTAINER_LIMITS, type HierarchyCrumb } from "@repo/shared";
import { Button, Dialog, DialogContent, Tree, type TreeNode } from "@/components/ui";
import type { HierarchyContainerRow, HierarchyNodesResponse, HierarchyProjectRow } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { placeOfKey, useLevels } from "./use-levels";

export interface MoveDialogProps {
  node: HierarchyContainerRow | HierarchyProjectRow;
  /** From the client down to where it is now. */
  path: readonly HierarchyCrumb[];
  /** `null` is directly under the client. Rejects with what went wrong. */
  onMove: (containerId: string | null) => Promise<unknown>;
  onClose: () => void;
}

const keyOf = (crumb: HierarchyCrumb) => `${crumb.nodeType}:${crumb.id}`;

/** The folders of the same client that can take it: not itself, nor what is inside it, nor one too deep. */
export function MoveDialog({ node, path, onMove, onClose }: MoveDialogProps) {
  const [client] = path;
  const rootKey = keyOf(client!);
  const here = keyOf(path.at(-1)!);
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set(path.map(keyOf)));
  const [target, setTarget] = React.useState(here);
  const [moving, setMoving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const levels = useLevels([...open].map(placeOfKey));

  // How many levels it needs below its new parent. What is deeper only the server knows.
  const height = node.nodeType === "production" ? 0 : node.counts.containers > 0 ? 2 : 1;
  const folders = (level: HierarchyNodesResponse | undefined, depth: number): TreeNode[] | undefined =>
    level?.containers
      .filter((folder) => folder.id !== node.id && depth + height <= CONTAINER_LIMITS.depth)
      .map((folder) => {
        const key = `container:${folder.id}`;
        const deeper = folder.counts.containers > 0 && depth + 1 + height <= CONTAINER_LIMITS.depth;
        return {
          id: key,
          label: folder.name,
          hasChildren: deeper,
          children: deeper ? (open.has(key) ? folders(levels.get(key), depth + 1) : undefined) : [],
        };
      });
  const nodes: TreeNode[] = [
    { id: rootKey, label: client!.name, hasChildren: true, children: folders(levels.get(rootKey), 1) },
  ];

  const move = async () => {
    setMoving(true);
    setError(null);
    try {
      await onMove(target === rootKey ? null : target.slice("container:".length));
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
        title={`Move ${node.name}`}
        description="Choose a folder of the same client."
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
          onToggle={(id, expanded) =>
            setOpen((current) => {
              const next = new Set(current);
              if (expanded) next.add(id);
              else next.delete(id);
              return next;
            })
          }
          selectedId={target}
          onSelect={(chosen) => setTarget(chosen.id)}
        />
        {error === null ? null : (
          <p role="alert" className="pt-3 text-body-sm text-status-urgent-fg">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
