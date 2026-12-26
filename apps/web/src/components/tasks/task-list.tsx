"use client";

import { ListTodoIcon } from "lucide-react";
import { EmptyState, InlineLabel, LoadMore, Row, RowList } from "@/components/ui";
import type { WorkspaceTaskRow } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { dueText } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { PRIORITIES } from "./new-task-dialog";

export interface TaskListProps {
  tasks: readonly WorkspaceTaskRow[];
  selectedTaskId: string | null;
  /** Something is searched or filtered for. */
  isFiltered: boolean;
  /** Where the tasks are of more than one. */
  showProjectName: boolean;
  onSelectTask: (task: WorkspaceTaskRow) => void;
  loadingMore: boolean;
  /** Left out when there is no more. */
  onLoadMore?: () => void;
}

/** As wide in the header as in every row; below 1024px a row has two lines and no header. */
const WIDTH = { due: "lg:w-28", priority: "lg:w-16", assignee: "lg:w-36", status: "lg:w-28" } as const;

const Columns = () => (
  <div
    data-task-columns=""
    aria-hidden="true"
    className="flex items-center gap-3 border-b border-subtle bg-chrome px-2 py-2 text-caption text-fg-secondary max-lg:hidden"
  >
    <span data-column="" className="min-w-0 flex-1">
      Task
    </span>
    <span className="flex gap-4">
      <span data-column="" className={WIDTH.due}>
        Due
      </span>
      <span data-column="" className={WIDTH.priority}>
        Priority
      </span>
      <span data-column="" className={WIDTH.assignee}>
        Assignee
      </span>
    </span>
    <span data-column="" className={WIDTH.status}>
      Status
    </span>
  </div>
);

/** The tasks as rows, the last changed first. */
export function TaskList({ tasks, selectedTaskId, isFiltered, showProjectName, onSelectTask, loadingMore, onLoadMore }: TaskListProps) {
  if (tasks.length === 0) {
    return (
      <EmptyState flat icon={<ListTodoIcon strokeWidth={ICON_STROKE} />} message={isFiltered ? "No tasks match." : "No tasks yet."} />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div>
      <Columns />
      <RowList aria-label="Tasks">
        {tasks.map((task) => (
          <Row
            key={task.id}
            title={
              <>
                {task.title}
                {showProjectName ? <span className="pl-2 text-caption text-fg-muted">{task.projectName}</span> : null}
              </>
            }
            current={task.id === selectedTaskId}
            onSelect={() => onSelectTask(task)}
            details={
              <span className="flex min-w-0 items-center gap-4">
                <span data-column="" className={cn("shrink-0", WIDTH.due, task.dueAt === null && "max-lg:hidden")}>{dueText(task.dueAt)}</span>
                <span data-column="" className={cn("shrink-0", WIDTH.priority)}>{PRIORITIES.find(({ value }) => value === task.priority)?.label}</span>
                <span data-column="" className={cn("flex min-w-0", WIDTH.assignee)}>
                  <InlineLabel label="Assignee" text={task.assigneeName ?? "Unassigned"} person={task.assigneeName !== null} />
                </span>
              </span>
            }
            meta={
              <span data-column="" className={cn("block max-w-28 truncate max-lg:text-right", WIDTH.status)}>
                {task.statusLabel}
              </span>
            }
          />
        ))}
      </RowList>
      </div>
      {onLoadMore ? <LoadMore flat loading={loadingMore} onClick={onLoadMore} /> : null}
    </div>
  );
}
