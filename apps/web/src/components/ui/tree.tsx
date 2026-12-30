"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import type { DragProps } from "@/lib/use-drag-move";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { Spinner } from "./spinner";

export interface TreeNode {
  id: string;
  label: string;
  /** With an address the row is a link, so it can be opened in a new tab. */
  href?: string;
  /** A 16px icon. */
  icon?: React.ReactNode;
  /** Short text at the right, such as a count or initials. Not a control. */
  meta?: React.ReactNode;
  /** Says that there is a level below which has not been loaded. */
  hasChildren?: boolean;
  /** Undefined until loaded; an empty array when known to be empty. */
  children?: readonly TreeNode[];
  /** From `useDragMove`. */
  dragProps?: DragProps;
}

export interface TreeProps {
  "aria-label": string;
  nodes: readonly TreeNode[];
  expandedIds: ReadonlySet<string>;
  /** Load `children` here when the node has none yet. */
  onToggle: (id: string, expanded: boolean) => void;
  selectedId?: string;
  onSelect?: (node: TreeNode) => void;
  className?: string;
}

interface VisibleRow {
  node: TreeNode;
  parentId: string | null;
  level: number;
  position: number;
  setSize: number;
}

const canExpand = (node: TreeNode) => (node.children ? node.children.length > 0 : node.hasChildren === true);

function visibleRows(
  nodes: readonly TreeNode[],
  expandedIds: ReadonlySet<string>,
  parentId: string | null = null,
  level = 1,
): VisibleRow[] {
  return nodes.flatMap((node, index) => [
    { node, parentId, level, position: index + 1, setSize: nodes.length },
    ...(node.children && expandedIds.has(node.id) ? visibleRows(node.children, expandedIds, node.id, level + 1) : []),
  ]);
}

/**
 * The WAI-ARIA tree for both trees of a workspace: clients, folders and projects
 * (Tree A), and the raw footage of a project (Tree B). The caller holds the nodes
 * and what is open, so levels can load one at a time.
 *
 * Keys: Up and Down move over the visible rows, Home and End go to the ends, Right
 * opens or enters, Left closes or goes to the parent, Enter and Space choose, a
 * letter jumps to the next row that starts with it.
 */
export function Tree({ nodes, expandedIds, onToggle, selectedId, onSelect, className, ...rest }: TreeProps) {
  const elements = React.useRef(new Map<string, HTMLElement>());
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const rows = visibleRows(nodes, expandedIds);

  const isVisible = (id: string | null | undefined) => rows.some((row) => row.node.id === id);
  const tabStop = isVisible(activeId) ? activeId : isVisible(selectedId) ? selectedId : rows[0]?.node.id;

  const focusRow = (row: VisibleRow | undefined) => {
    if (row) elements.current.get(row.node.id)?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const row = rows[index]!;
    const expandable = canExpand(row.node);
    const expanded = expandable && expandedIds.has(row.node.id);
    switch (event.key) {
      case "ArrowDown":
        focusRow(rows[index + 1]);
        break;
      case "ArrowUp":
        focusRow(rows[index - 1]);
        break;
      case "Home":
        focusRow(rows[0]);
        break;
      case "End":
        focusRow(rows.at(-1));
        break;
      case "ArrowRight":
        if (expandable && !expanded) onToggle(row.node.id, true);
        else if (rows[index + 1]?.parentId === row.node.id) focusRow(rows[index + 1]);
        break;
      case "ArrowLeft":
        if (expanded) onToggle(row.node.id, false);
        else focusRow(rows.find((other) => other.node.id === row.parentId));
        break;
      case "Enter":
      case " ":
        event.currentTarget.click();
        break;
      default: {
        if (event.key.length !== 1) return;
        const letter = event.key.toLowerCase();
        const after = [...rows.slice(index + 1), ...rows.slice(0, index)];
        focusRow(after.find((other) => other.node.label.toLowerCase().startsWith(letter)));
      }
    }
    event.preventDefault();
  };

  return (
    <div role="tree" aria-label={rest["aria-label"]} className={className}>
      {rows.map((row, index) => (
        <TreeRow
          key={row.node.id}
          ref={(element) => {
            if (element) elements.current.set(row.node.id, element);
            else elements.current.delete(row.node.id);
          }}
          node={row.node}
          level={row.level}
          position={row.position}
          setSize={row.setSize}
          expanded={canExpand(row.node) ? expandedIds.has(row.node.id) : undefined}
          selected={row.node.id === selectedId}
          tabIndex={row.node.id === tabStop ? 0 : -1}
          onToggle={() => onToggle(row.node.id, !expandedIds.has(row.node.id))}
          onSelect={() => onSelect?.(row.node)}
          onFocus={() => setActiveId(row.node.id)}
          onKeyDown={(event) => onKeyDown(event, index)}
        />
      ))}
    </div>
  );
}

export interface TreeRowProps {
  node: TreeNode;
  /** From 1. */
  level: number;
  position: number;
  setSize: number;
  /** Undefined when there is nothing below. */
  expanded: boolean | undefined;
  selected: boolean;
  tabIndex: 0 | -1;
  onToggle: () => void;
  onSelect: () => void;
  onFocus: () => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}

/** One 28px row (44px on touch), indented 12px for each level. `Tree` renders it. */
export const TreeRow = React.forwardRef<HTMLElement, TreeRowProps>(function TreeRow(
  { node, level, position, setSize, expanded, selected, tabIndex, onToggle, onSelect, onFocus, onKeyDown },
  ref,
) {
  const metaId = React.useId();
  const loading = expanded === true && node.children === undefined;
  const props = {
    ...node.dragProps,
    role: "treeitem",
    "aria-label": node.label,
    "aria-describedby": node.meta ? metaId : undefined,
    "aria-level": level,
    "aria-posinset": position,
    "aria-setsize": setSize,
    "aria-expanded": expanded,
    "aria-selected": selected,
    "aria-current": selected && node.href ? ("page" as const) : undefined,
    "aria-busy": loading || undefined,
    tabIndex,
    onClick: onSelect,
    onFocus,
    onKeyDown,
    style: { paddingInlineStart: `calc(var(--tree-indent) * ${level - 1})` },
    className: cn(
      "group/ic relative flex min-h-tree-row cursor-pointer items-center pr-2 text-body-sm -outline-offset-2 select-none pointer-coarse:min-h-11",
      "data-[drop=over]:bg-selected",
      selected
        ? "bg-selected text-fg-strong before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent-text"
        : "text-fg-primary hover:bg-raised",
    ),
  };
  const content = (
    <>
      {expanded === undefined ? (
        <span className="w-6 shrink-0 pointer-coarse:w-11" />
      ) : (
        // For the pointer only: the row says its state, and the arrow keys change it.
        <span
          aria-hidden="true"
          data-tree-toggle=""
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onToggle();
          }}
          className="flex w-6 shrink-0 items-center justify-center self-stretch text-fg-secondary hover:text-fg-strong pointer-coarse:w-11"
        >
          {loading ? (
            <Spinner className="size-3.5" />
          ) : (
            <ChevronRightIcon
              strokeWidth={ICON_STROKE}
              className={cn("size-3.5 transition-transform duration-120 ease-out", expanded && "rotate-90")}
            />
          )}
        </span>
      )}
      {node.icon ? (
        <span aria-hidden="true" className="mr-2 shrink-0 text-fg-secondary [&>.lucide]:size-4">
          {node.icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{node.label}</span>
      {node.meta ? (
        <span id={metaId} className="ml-2 shrink-0 text-fg-secondary">
          {node.meta}
        </span>
      ) : null}
    </>
  );
  return node.href === undefined ? (
    <div ref={ref as React.Ref<HTMLDivElement>} {...props}>
      {content}
    </div>
  ) : (
    <Link ref={ref as React.Ref<HTMLAnchorElement>} href={node.href} {...props}>
      {content}
    </Link>
  );
});
