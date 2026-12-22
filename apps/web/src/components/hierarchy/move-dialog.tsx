"use client";

import * as React from "react";
import type { HierarchyCrumb } from "@repo/shared";
import type { TreeNode } from "@/components/ui";
import type { HierarchyContainerRow, HierarchyNodesResponse, HierarchyProjectRow } from "@/lib/api-client";
import { fitsAt } from "@/lib/hierarchy";
import { MoveTreeDialog } from "./move-tree-dialog";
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
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set(path.map(keyOf)));
  const levels = useLevels([...open].map(placeOfKey));

  const folders = (level: HierarchyNodesResponse | undefined, depth: number): TreeNode[] | undefined =>
    level?.containers
      .filter((folder) => folder.id !== node.id && fitsAt(node, depth))
      .map((folder) => {
        const key = `container:${folder.id}`;
        const deeper = folder.counts.containers > 0 && fitsAt(node, depth + 1);
        return {
          id: key,
          label: folder.name,
          hasChildren: deeper,
          children: deeper ? (open.has(key) ? folders(levels.get(key), depth + 1) : undefined) : [],
        };
      });

  return (
    <MoveTreeDialog
      title={`Move ${node.name}`}
      description="Choose a folder of the same client."
      nodes={[{ id: rootKey, label: client!.name, hasChildren: true, children: folders(levels.get(rootKey), 1) }]}
      open={open}
      onOpenChange={setOpen}
      here={keyOf(path.at(-1)!)}
      onMove={(target) => onMove(target === rootKey ? null : target.slice("container:".length))}
      onClose={onClose}
    />
  );
}
