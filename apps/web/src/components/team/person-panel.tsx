"use client";

import * as React from "react";
import { LoadProblem } from "@/components/hierarchy/not-available";
import { VIDEO_STATUS } from "@/components/production/use-edited";
import { Button, PagePanel, Row, RowList, Section, SkeletonRows, StatusLabel } from "@/components/ui";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { dueText, taskHref } from "@/lib/hierarchy";
import { REVIEW_STATUS } from "@/lib/review-status";
import { roleLabel } from "@/lib/role-label";
import { isPast, since } from "@/lib/since";
import type { TeamPersonResponse, TeamPersonTask, TeamPersonVideo } from "@/lib/team-wire";
import { useCursorList } from "@/lib/use-cursor-list";
import { workOf } from "./team-table";

type Page<T> = TeamPersonResponse & { nextCursor: string | null; items: T[] };
const itemsOf = <T,>(page: Page<T>) => page.items;

/** What one person has on and has made. To look at: their work is changed where it is. */
export function PersonPanel({ userId, onClose }: { userId: string; onClose: () => void }) {
  const tasks = useCursorList<Page<TeamPersonTask>, TeamPersonTask>({
    queryKey: ["team", "person", userId, "tasks"],
    fetchPage: async (cursor, signal) => {
      const page = await api.getTeamPerson(userId, cursor ? { tasksCursor: cursor } : {}, signal);
      return { ...page, items: page.tasks, nextCursor: page.tasksNextCursor };
    },
    itemsOf,
  });
  // The first videos came with the first tasks; only what is after them is asked for.
  const { person, deliverables, deliverablesNextCursor } = tasks.first ?? {};
  const [wantsMore, setWantsMore] = React.useState(false);
  const videos = useCursorList<Page<TeamPersonVideo>, TeamPersonVideo>({
    queryKey: ["team", "person", userId, "videos", deliverablesNextCursor],
    fetchPage: async (cursor, signal) => {
      const page = await api.getTeamPerson(userId, { deliverablesCursor: cursor ?? deliverablesNextCursor ?? undefined }, signal);
      return { ...page, items: page.deliverables, nextCursor: page.deliverablesNextCursor };
    },
    itemsOf,
    enabled: wantsMore && Boolean(deliverablesNextCursor),
  });
  const allVideos = [...(deliverables ?? []), ...(wantsMore ? videos.items : [])];
  const hasMoreVideos = wantsMore ? videos.hasMore || Boolean(videos.error && !videos.first) : Boolean(deliverablesNextCursor);
  const moreVideos = () => {
    if (!wantsMore) setWantsMore(true);
    else if (videos.first) videos.loadMore();
    else void videos.reload();
  };

  return (
    <PagePanel title={person?.name ?? "Workload"} onClose={onClose}>
      {tasks.error && !tasks.first ? (
        <LoadProblem error={tasks.error} onRetry={() => void tasks.reload()} />
      ) : tasks.loading || !person ? (
        <SkeletonRows />
      ) : (
        <div className="flex min-w-0 flex-col">
          <p className="text-body-sm text-fg-secondary">
            {[roleLabel(person.role), workOf(person), `${person.deliveredThisWeek} delivered this week`].join(" · ")}
          </p>
          <p className="mb-4 flex flex-wrap items-center gap-x-3 text-body-sm text-fg-secondary">
            {person.lastActivityAt ? `Last active ${since(person.lastActivityAt)} ago` : "Not active yet"}
            {person.inactive ? <StatusLabel status="attention" label="Inactive" /> : null}
          </p>
          <Section title="Open tasks" count={person.workload}>
            {tasks.items.length === 0 ? (
              <p className="text-body-sm text-fg-muted">No open tasks.</p>
            ) : (
              <RowList aria-label="Open tasks">
                {tasks.items.map((task) => (
                  <Row
                    key={task.id}
                    href={taskHref(task.projectId, task.id)}
                    title={
                      <Lines name={task.title} project={task.projectName}>
                        <StatusLabel status={VIDEO_STATUS[task.category].status} label={task.status} />
                        <Due dueAt={task.dueAt} />
                      </Lines>
                    }
                  />
                ))}
              </RowList>
            )}
            {tasks.hasMore ? <More label="More tasks" loading={tasks.loadingMore} onClick={tasks.loadMore} /> : null}
          </Section>
          <Section title="Videos" divided>
            {allVideos.length === 0 ? (
              <p className="text-body-sm text-fg-muted">No videos yet.</p>
            ) : (
              <RowList aria-label="Videos">
                {allVideos.map((video) => (
                  <Row
                    key={video.id}
                    href={`/projects/${encodeURIComponent(video.projectId)}`}
                    title={
                      <Lines name={video.name} project={video.projectName}>
                        {video.deliveredAt ? (
                          <StatusLabel status="success" label="Delivered" />
                        ) : (
                          <StatusLabel status={REVIEW_STATUS[video.status].tone} label={REVIEW_STATUS[video.status].label} />
                        )}
                      </Lines>
                    }
                  />
                ))}
              </RowList>
            )}
            {hasMoreVideos || (wantsMore && videos.loading) ? (
              <More label="More videos" loading={wantsMore && (videos.loading || videos.loadingMore) && !videos.error} onClick={moreVideos} />
            ) : null}
          </Section>
        </div>
      )}
    </PagePanel>
  );
}

function Lines({ name, project, children }: { name: string; project: string; children: React.ReactNode }) {
  return (
    <span className="flex min-w-0 flex-col py-2">
      <span className="truncate font-semibold text-fg-strong">{name}</span>
      <span className="truncate text-caption text-fg-secondary">{project}</span>
      <span className="flex flex-wrap items-center gap-x-3">{children}</span>
    </span>
  );
}

function Due({ dueAt }: { dueAt: string | null }) {
  const text = dueText(dueAt);
  if (!dueAt || !text) return null;
  const isLate = isPast(dueAt);
  return <span className={cn("text-body-sm", isLate ? "text-status-urgent-fg" : "text-fg-secondary")}>{isLate ? `${text}, overdue` : text}</span>;
}

const More = ({ label, loading, onClick }: { label: string; loading: boolean; onClick: () => void }) => (
  <Button flat size="sm" className="self-center" loading={loading} onClick={onClick}>
    {label}
  </Button>
);
