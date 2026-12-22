"use client";

import * as React from "react";
import { BriefcaseIcon, ClapperboardIcon, FolderIcon } from "lucide-react";
import { NO_CLIENT_ROOT, type HierarchyCrumb } from "@repo/shared";
import { Tree, type TreeNode } from "@/components/ui";
import type { HierarchyNodesResponse } from "@/lib/api-client";
import { crumbHref } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import type { HierarchyClientsPage } from "./projects-shell";
import { useLayoutMode } from "./use-layout-mode";
import { placeOfKey, useLevels } from "./use-levels";
import type { NodeActions } from "./use-node-actions";

export const treeId = (step: Pick<HierarchyCrumb, "nodeType" | "id">) => `${step.nodeType}:${step.id}`;

const ICONS = {
  client: <BriefcaseIcon strokeWidth={ICON_STROKE} />,
  container: <FolderIcon strokeWidth={ICON_STROKE} />,
  production: <ClapperboardIcon strokeWidth={ICON_STROKE} />,
};

export interface ProjectsTreeProps {
  clients: HierarchyClientsPage;
  /** From the client down to the page; empty where the page is not in the tree. */
  path: readonly HierarchyCrumb[];
  open: ReadonlySet<string>;
  onToggle: (id: string, expanded: boolean) => void;
  actions: NodeActions;
}

/** Tree A: clients, folders, projects. A level is read when it is opened. */
export function ProjectsTree({ clients, path, open, onToggle, actions }: ProjectsTreeProps) {
  const { carry } = useLayoutMode();
  const levels = useLevels([...open].map(placeOfKey));

  // A level has at most one page here; the page of its parent has the rest.
  const more = (id: string, href: string, cut: boolean): TreeNode[] => (cut ? [{ id: `more:${id}`, label: "Show all", href }] : []);

  const below = (id: string, href: string, level: HierarchyNodesResponse | undefined): TreeNode[] | undefined => {
    if (!open.has(id) || !level) return undefined;
    return [
      ...[...level.containers, ...level.projects].map((node): TreeNode => {
        const key = treeId(node);
        const at = [...level.path, { nodeType: node.nodeType, id: node.id, name: node.name }];
        const isFolder = node.nodeType === "container";
        const nodeHref = isFolder ? carry(crumbHref(node)) : crumbHref(node);
        const hasChildren = isFolder && node.counts.containers + node.counts.projects > 0;
        return {
          id: key,
          label: node.name,
          icon: ICONS[node.nodeType],
          href: nodeHref,
          hasChildren,
          children: hasChildren ? below(key, nodeHref, levels.get(key)) : [],
          dragProps: { ...actions.dragFor(node, level.path), ...(isFolder ? actions.dropFor(`tree:${key}`, at) : {}) },
        };
      }),
      ...more(id, href, level.nextCursor !== null),
    ];
  };

  const roots = [
    ...clients.clients.map(({ id, name }) => ({ id, name })),
    ...(clients.unassigned ? [{ id: NO_CLIENT_ROOT, name: "No client" }] : []),
  ];
  const nodes: TreeNode[] = [
    ...roots.map(({ id, name }): TreeNode => {
      const key = treeId({ nodeType: "client", id });
      const href = carry(crumbHref({ nodeType: "client", id }));
      return {
        id: key,
        label: name,
        icon: ICONS.client,
        href,
        // Its count is of projects alone, and a client may hold folders only.
        hasChildren: true,
        children: below(key, href, levels.get(key)),
        dragProps: actions.dropFor(`tree:${key}`, [{ nodeType: "client", id, name }]),
      };
    }),
    ...more("clients", "/projects", clients.nextCursor !== null),
  ];
  const here = path.at(-1);
  return (
    <Tree
      aria-label="Projects"
      nodes={nodes}
      expandedIds={open}
      onToggle={onToggle}
      selectedId={here ? treeId(here) : undefined}
    />
  );
}
