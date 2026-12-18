"use client";

import * as React from "react";
import { PlusIcon } from "lucide-react";
import type { TaskPriority } from "@repo/shared";
import {
  Button,
  CountNumeral,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  FilmLeader,
  getClipColor,
  getInitials,
} from "@repo/ui";
import type {
  KanbanBoardResponse,
  WorkspaceTaskRow,
} from "@/lib/api-client";
import { unassignedChip } from "@/lib/design-tokens";

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  urgent: "Urgent",
};

export function formatTaskDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export interface TaskKanbanBoardProps {
  board: KanbanBoardResponse;
  selectedTaskId?: string | null;
  /** From the project's `_perm`; cards carry their own. */
  canCreate?: boolean;
  showProjectName?: boolean;
  onSelectTask: (task: WorkspaceTaskRow) => void;
  onMoveTask: (taskId: string, targetStatusId: string) => Promise<void>;
  onAddInColumn?: (statusId: string) => void;
}

export function TaskKanbanBoard({
  board,
  selectedTaskId,
  canCreate = false,
  showProjectName = false,
  onSelectTask,
  onMoveTask,
  onAddInColumn,
}: TaskKanbanBoardProps) {
  const [dragTaskId, setDragTaskId] = React.useState<string | null>(null);
  const [dragOverStatusId, setDragOverStatusId] = React.useState<string | null>(
    null,
  );

  return (
    <div className="flex w-full min-w-0 gap-3 overflow-x-auto pb-4 [scrollbar-width:thin]">
      {board.statuses.map((status) => {
        const col = board.columns[status.id] ?? {
          tasks: [],
          hasMore: false,
          totalCount: 0,
        };
        const isDropTarget = dragOverStatusId === status.id;

        return (
          <div
            key={status.id}
            onDragOver={(e) => {
              e.preventDefault();
              if (dragOverStatusId !== status.id) {
                setDragOverStatusId(status.id);
              }
            }}
            onDragLeave={() => {
              if (dragOverStatusId === status.id) {
                setDragOverStatusId(null);
              }
            }}
            onDrop={() => {
              setDragOverStatusId(null);
              if (dragTaskId) {
                void onMoveTask(dragTaskId, status.id);
                setDragTaskId(null);
              }
            }}
            className={`flex w-68 shrink-0 flex-col rounded-md border bg-inset transition-colors ${
              isDropTarget ? "border-foreground/50" : "border-border"
            }`}
          >
            <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: status.color }}
                />
                <span className="truncate text-sm font-medium text-foreground">
                  {status.label}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <CountNumeral
                  value={col.totalCount}
                  className="text-xs text-muted-foreground"
                />
                {canCreate && onAddInColumn ? (
                  <button
                    type="button"
                    onClick={() => onAddInColumn(status.id)}
                    aria-label={`Add task to ${status.label}`}
                    className="inline-flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <PlusIcon className="size-3.5" />
                  </button>
                ) : null}
              </div>
            </div>

            <div className="flex flex-1 flex-col gap-2 p-2">
              {col.tasks.length === 0 ? (
                <div className="rounded border border-dashed border-border/70 px-3 py-6 text-center text-xs text-muted-foreground">
                  No tasks
                </div>
              ) : (
                col.tasks.map((task) => {
                  const clip = getClipColor(task.assigneeId ?? task.id);
                  const isSelected = selectedTaskId === task.id;
                  return (
                    <button
                      key={task.id}
                      type="button"
                      draggable={task._perm?.actions.includes("update") ?? false}
                      onDragStart={() => setDragTaskId(task.id)}
                      onDragEnd={() => {
                        setDragTaskId(null);
                        setDragOverStatusId(null);
                      }}
                      onClick={() => onSelectTask(task)}
                      className={`flex min-h-11 w-full flex-col gap-2 rounded-md border p-3 text-left transition-colors ${
                        isSelected
                          ? "border-foreground bg-accent"
                          : "border-border bg-card hover:bg-accent/50"
                      }`}
                      style={{ borderLeft: `3px solid ${clip.hex}` }}
                    >
                      {showProjectName ? (
                        <span className="truncate font-mono text-xs text-muted-foreground">
                          {task.projectName}
                        </span>
                      ) : null}
                      <span className="line-clamp-2 text-sm font-medium text-foreground">
                        {task.title}
                      </span>
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>{PRIORITY_LABELS[task.priority]}</span>
                        <div className="flex items-center gap-2">
                          {task.dueAt ? (
                            <span className="font-mono tabular-nums">
                              {formatTaskDate(task.dueAt)}
                            </span>
                          ) : null}
                          {task.assigneeName ? (
                            <span
                              className="inline-flex size-5 items-center justify-center rounded-full text-xs font-medium text-accent-fg"
                              style={{ backgroundColor: clip.hex }}
                              title={task.assigneeName}
                            >
                              {getInitials(task.assigneeName)}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface TaskListViewProps {
  tasks: WorkspaceTaskRow[];
  hasMore: boolean;
  canCreate?: boolean;
  showProjectName?: boolean;
  onSelectTask: (task: WorkspaceTaskRow) => void;
  onLoadMore: () => Promise<void>;
  onCreateClick?: () => void;
}

export function TaskListView({
  tasks,
  hasMore,
  canCreate = false,
  showProjectName = false,
  onSelectTask,
  onLoadMore,
  onCreateClick,
}: TaskListViewProps) {
  if (tasks.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia>
            <FilmLeader />
          </EmptyMedia>
          <EmptyTitle>No tasks yet</EmptyTitle>
          <EmptyDescription>
            Add a flat deliverable task to track deadlines and review status.
          </EmptyDescription>
        </EmptyHeader>
        {canCreate && onCreateClick ? (
          <Button className="min-h-11" onClick={onCreateClick}>
            New task
          </Button>
        ) : null}
      </Empty>
    );
  }

  return (
    <div className="space-y-3">
      <div className="divide-y divide-border rounded-md border border-border bg-card">
        {tasks.map((task) => {
          const clip = getClipColor(task.assigneeId ?? task.id);
          return (
            <button
              key={task.id}
              type="button"
              onClick={() => onSelectTask(task)}
              className="flex min-h-14 w-full flex-col gap-2 px-4 py-3 text-left transition-colors hover:bg-accent/50 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: task.statusColor }}
                />
                <div className="min-w-0">
                  <span className="block truncate text-sm font-medium text-foreground">
                    {task.title}
                  </span>
                  {showProjectName ? (
                    <span className="block truncate text-xs text-muted-foreground">
                      {task.projectName}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-5 text-xs text-muted-foreground">
                <span>{task.statusLabel}</span>
                <span>{PRIORITY_LABELS[task.priority]}</span>
                <span className="font-mono tabular-nums">
                  {formatTaskDate(task.dueAt)}
                </span>
                <span
                  className="inline-flex size-6 items-center justify-center rounded-full text-xs font-medium text-accent-fg"
                  style={{
                    backgroundColor: task.assigneeName ? clip.hex : unassignedChip.background,
                    color: task.assigneeName ? unassignedChip.assignedText : unassignedChip.text,
                  }}
                >
                  {task.assigneeName ? getInitials(task.assigneeName) : "—"}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {hasMore ? (
        <div className="flex justify-center">
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => {
              void onLoadMore();
            }}
          >
            Load more tasks
          </Button>
        </div>
      ) : null}
    </div>
  );
}
