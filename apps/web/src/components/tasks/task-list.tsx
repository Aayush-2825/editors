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

/** The tasks as rows, the last changed first. */
export function TaskList({ tasks, selectedTaskId, isFiltered, showProjectName, onSelectTask, loadingMore, onLoadMore }: TaskListProps) {
  if (tasks.length === 0) {
    return (
      <EmptyState flat icon={<ListTodoIcon strokeWidth={ICON_STROKE} />} message={isFiltered ? "No tasks match." : "No tasks yet."} />
    );
  }
  return (
    <div className="flex flex-col gap-3">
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
              <span className="flex items-center gap-4">
                <span className={cn("shrink-0 lg:w-28", task.dueAt === null && "max-lg:hidden")}>{dueText(task.dueAt)}</span>
                <span className="shrink-0 lg:w-16">{PRIORITIES.find(({ value }) => value === task.priority)?.label}</span>
                <span className="flex min-w-0 lg:w-36">
                  <InlineLabel label="Assignee" text={task.assigneeName ?? "Unassigned"} person={task.assigneeName !== null} />
                </span>
              </span>
            }
            meta={<span className="block max-w-28 truncate text-right lg:w-28">{task.statusLabel}</span>}
          />
        ))}
      </RowList>
      {onLoadMore ? <LoadMore flat loading={loadingMore} onClick={onLoadMore} /> : null}
    </div>
  );
}
