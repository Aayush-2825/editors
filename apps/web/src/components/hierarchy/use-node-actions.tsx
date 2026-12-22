"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HierarchyCrumb } from "@repo/shared";
import { MenuItem, MenuLabel, useToast } from "@/components/ui";
import {
  api,
  ApiClientError,
  type HierarchyContainerRow,
  type HierarchyProjectRow,
} from "@/lib/api-client";
import { canMoveTo, HIERARCHY_KEY } from "@/lib/hierarchy";
import { locked, offers } from "@/lib/perm";
import { disabledCopy, errorCopy } from "@/lib/reason-copy";
import { useDragMove, type DragProps } from "@/lib/use-drag-move";
import { DeleteDialog } from "./delete-dialog";
import { MoveDialog } from "./move-dialog";
import { NameDialog } from "./name-dialog";

export type TreeRow = HierarchyContainerRow | HierarchyProjectRow;
type Path = readonly HierarchyCrumb[];
type Open = { action: "rename" | "move" | "delete"; node: TreeRow; path: Path };

export interface NodeActions {
  /** `MenuItem`s, or undefined for someone who can do nothing with it. `path` is where it is. */
  menuFor: (node: TreeRow, path: Path) => React.ReactNode;
  /** Lets it be dragged, for someone who may move it. */
  dragFor: (node: TreeRow, path: Path) => DragProps | undefined;
  /** Lets a folder or a client be dropped on. `path` ends in it; `key` is its own on the page. */
  dropFor: (key: string, path: Path) => DragProps;
}

/** Someone else was first: what the person decided on is no longer what is there. */
const isStale = (error: unknown) =>
  error instanceof ApiClientError && (error.code === "STALE_RESOURCE" || error.code === "PROJECT_MOVED");

/** The container a path ends in; null directly under the client. */
export const containerOf = (path: readonly HierarchyCrumb[]) => {
  const last = path.findLast((step) => step.nodeType !== "production");
  return last?.nodeType === "container" ? last.id : null;
};

/** Files a folder or a project somewhere else, as it was last seen. */
const moveNode = (node: TreeRow, from: string | null, to: string | null) =>
  node.nodeType === "production"
    ? api.placeProject(node.id, { containerId: to, expectedContainerId: from })
    : api.moveContainer(node.id, { parentId: to, expectedRowVersion: node.rowVersion });

/** Rename, move and delete of a folder or a project: its menu, its drag, and the dialog that is open. */
export function useNodeActions(): NodeActions & { dialog: React.ReactNode } {
  const queryClient = useQueryClient();
  const { push } = useToast();
  const [open, setOpen] = React.useState<Open | null>(null);
  const close = () => setOpen(null);

  /** Does it, says so and reads the tree again. A dialog stays for what can be put right in it. */
  const run = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      push({ message: done, tone: "success" });
    } catch (error) {
      if (!isStale(error)) throw error;
      push({ message: errorCopy(error), tone: "attention" });
    } finally {
      void queryClient.invalidateQueries({ queryKey: HIERARCHY_KEY });
    }
  };

  const { drag, drop } = useDragMove<{ node: TreeRow; path: Path }, Path>(
    ({ node, path }, to) => canMoveTo(node, path, to),
    ({ node, path }, to) => {
      // Nothing moves on screen before the server agrees, so a refused move has nothing to undo.
      run(() => moveNode(node, containerOf(path), containerOf(to)), "Moved.").catch((error: unknown) =>
        push({ message: errorCopy(error), tone: "urgent" }),
      );
    },
  );

  const menuFor = (node: TreeRow, path: Path): React.ReactNode => {
    const items = [
      { action: "rename", needs: "update", label: "Rename" },
      { action: "move", needs: "update", label: "Move to…" },
      { action: "delete", needs: "delete", label: "Delete" },
    ] as const;
    const offered = items.filter((item) => offers(node._perm, item.needs));
    if (offered.length === 0) return undefined;
    const isLocked = offered.some((item) => locked(node._perm, item.needs));
    return (
      <>
        {isLocked ? <MenuLabel>{disabledCopy("update", "read_only")}</MenuLabel> : null}
        {offered.map(({ action, needs, label }) => (
          <MenuItem
            key={action}
            disabled={locked(node._perm, needs)}
            destructive={action === "delete" && !isLocked}
            onSelect={() => setOpen({ action, node, path })}
          >
            {label}
          </MenuItem>
        ))}
      </>
    );
  };

  let dialog: React.ReactNode = null;
  if (open) {
    const { action, node, path } = open;
    const isProject = node.nodeType === "production";
    if (action === "rename") {
      dialog = (
        <NameDialog
          title={isProject ? "Rename project" : "Rename folder"}
          label="Name"
          initial={node.name}
          submitLabel="Rename"
          maxLength={140}
          onClose={close}
          onSubmit={(name) =>
            run(
              () =>
                isProject
                  ? api.updateProject(node.id, { name })
                  : api.renameContainer(node.id, { name, expectedRowVersion: node.rowVersion }),
              "Renamed.",
            )
          }
        />
      );
    } else if (action === "move") {
      dialog = (
        <MoveDialog
          node={node}
          path={path}
          onClose={close}
          onMove={(to) => run(() => moveNode(node, containerOf(path), to), "Moved.")}
        />
      );
    } else {
      dialog = (
        <DeleteDialog
          node={node}
          onClose={close}
          onDelete={() =>
            run(
              () => (isProject ? api.deleteProject(node.id) : api.deleteContainer(node.id, node.rowVersion)),
              isProject ? "Project deleted." : "Folder deleted.",
            )
          }
        />
      );
    }
  }
  return {
    menuFor,
    dragFor: (node, path) => (node._perm.actions.includes("update") ? drag({ node, path }) : undefined),
    dropFor: drop,
    dialog,
  };
}
