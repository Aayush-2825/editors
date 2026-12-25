"use client";

import { ListTodoIcon } from "lucide-react";
import { EmptyState, InlineLabel, LoadMore, Row, RowList } from "@/components/ui";
import type { WorkspaceTaskRow } from "@/lib/api-client";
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
            meta={
              <span className="flex items-center gap-4">
                <span className="w-28 max-lg:hidden">{dueText(task.dueAt)}</span>
                <span className="w-16 max-md:hidden">{PRIORITIES.find(({ value }) => value === task.priority)?.label}</span>
                <span className="flex w-36 max-md:hidden">
                  <InlineLabel label="Assignee" text={task.assigneeName ?? "Unassigned"} person={task.assigneeName !== null} />
                </span>
                <span className="w-28 truncate text-right">{task.statusLabel}</span>
              </span>
            }
          />
        ))}
      </RowList>
      {onLoadMore ? <LoadMore flat loading={loadingMore} onClick={onLoadMore} /> : null}
    </div>
  );
}
