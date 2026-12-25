"use client";

import type { TaskPriority } from "@repo/shared";
import {
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  FilmLeader,
  getClipColor,
  getInitials,
} from "@repo/ui";
import type { WorkspaceTaskRow } from "@/lib/api-client";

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
              className="flex min-h-row w-full flex-col gap-2 px-4 py-1 text-left transition-colors hover:bg-accent/50 sm:flex-row sm:items-center sm:justify-between"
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
                  className={`inline-flex size-6 items-center justify-center rounded-full text-xs font-medium ${
                    task.assigneeName ? "text-accent-fg" : "bg-selected text-fg-secondary"
                  }`}
                  style={task.assigneeName ? { backgroundColor: clip.hex } : undefined}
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
