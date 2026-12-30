"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { INTERNAL_TENANT_ROLES } from "@repo/shared";
import {
  Button,
  EmptyState,
  ErrorState,
  FilterBar,
  flatButtonVariants,
  InlineSelect,
  LoadMore,
  SkeletonRows,
  StatusMark,
  type StatusName,
} from "@/components/ui";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { errorCopy } from "@/lib/reason-copy";
import { roleLabel } from "@/lib/role-label";
import {
  TEAM_ALERTS,
  TEAM_SORTS,
  type TeamAlert,
  type TeamDashboardResponse,
  type TeamPerson,
  type TeamSort,
  type TeamSummary,
} from "@/lib/team-wire";
import { CLIENTS_CUT, fetchAllProjects, PROJECTS_CUT, useCursorList } from "@/lib/use-cursor-list";
import type { Clients } from "./membership-fields";
import { TeamTable } from "./team-table";
import { isWords, NO_FILTERS, useWorkloadUrl } from "./use-workload-url";
import { CodecArt } from "@/components/icons/codec-art";
import { CodecIcon } from "@/components/icons/codec-icons";

const ALL = "all";
const ALERT: Record<TeamAlert, { label: string; status: StatusName }> = {
  overdue: { label: "Overdue", status: "urgent" },
  due_soon: { label: "Due soon", status: "attention" },
  inactive: { label: "Inactive", status: "neutral" },
};
const SORT_LABEL: Record<TeamSort, string> = {
  name: "Name",
  role: "Role",
  inProgress: "In progress",
  inReview: "In review",
  overdue: "Overdue",
  dueSoon: "Due soon",
  delivered: "Delivered this week",
  workload: "Open tasks",
  lastActivity: "Last active",
};
const orderLabels = (sort: TeamSort) => {
  if (isWords(sort)) return { asc: "A to Z", desc: "Z to A" };
  return sort === "lastActivity" ? { asc: "Oldest first", desc: "Latest first" } : { asc: "Lowest first", desc: "Highest first" };
};

type PersonItem = TeamPerson & { id: string };
const peopleOf = (page: TeamDashboardResponse): PersonItem[] => page.people.map((person) => ({ ...person, id: person.userId }));

/** The whole of who is filtered for, in a line. An alert does not narrow it. */
export const summaryText = ({ people, inProgress, inReview, overdue, dueSoon, deliveredThisWeek }: TeamSummary) =>
  [
    `${people} ${people === 1 ? "person" : "people"}`,
    `${inProgress} in progress`,
    `${inReview} in review`,
    `${overdue} overdue`,
    `${dueSoon} due soon`,
    `${deliveredThisWeek} delivered this week`,
  ].join(" · ");

/** What everybody has on, to look at: nothing here changes a thing. */
export function WorkloadTab({ clients }: { clients: Clients }) {
  const { url, setUrl, filters, direction, isFiltered } = useWorkloadUrl();
  const { sort, alert } = url;
  const list = useCursorList<TeamDashboardResponse, PersonItem>({
    queryKey: ["team", "dashboard", filters],
    fetchPage: (cursor, signal) => api.getTeamDashboard({ ...filters, ...(cursor ? { cursor } : {}) }, signal),
    itemsOf: peopleOf,
  });
  const projects = useQuery({ queryKey: ["projects", "all"], queryFn: () => fetchAllProjects() });
  const summary = list.first?.summary;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <FilterBar className="max-sm:grid max-sm:grid-cols-2">
        <InlineSelect
          field
          label="Role"
          value={url.role ?? ALL}
          options={[{ value: ALL, label: "All roles" }, ...INTERNAL_TENANT_ROLES.map((role) => ({ value: role, label: roleLabel(role) }))]}
          onChange={(role) => void setUrl({ role: role === ALL ? null : role })}
        />
        <InlineSelect
          field
          label="Project"
          value={url.project ?? ALL}
          placeholder="Another project"
          options={[{ value: ALL, label: "All projects" }, ...(projects.data?.items ?? []).map(({ id, name }) => ({ value: id, label: name }))]}
          onChange={(project) => void setUrl({ project: project === ALL ? null : project })}
        />
        <InlineSelect
          field
          label="Client"
          value={url.client ?? ALL}
          placeholder="Another client"
          options={[{ value: ALL, label: "All clients" }, ...(clients?.items ?? []).map(({ id, name }) => ({ value: id, label: name }))]}
          onChange={(client) => void setUrl({ client: client === ALL ? null : client })}
        />
        <span className="flex min-w-0 items-center gap-2 text-body-sm text-fg-secondary">
          <span aria-hidden="true" className="flex items-center gap-1">
            <CodecIcon name="sort" className="size-4.5" />
            Sort by
          </span>
          <InlineSelect
            field
            label="Sort by"
            value={sort}
            options={TEAM_SORTS.map((value) => ({ value, label: SORT_LABEL[value] }))}
            onChange={(next) => void setUrl({ sort: next, dir: null })}
          />
        </span>
        <InlineSelect
          field
          label="Order"
          value={direction}
          options={(["asc", "desc"] as const).map((value) => ({ value, label: orderLabels(sort)[value] }))}
          onChange={(dir) => void setUrl({ dir })}
        />
        <a href={api.getTeamCsvUrl(filters)} className={flatButtonVariants({ variant: "secondary" })}>
          <CodecIcon name="download" className="size-4.5" />
          Export CSV
        </a>
      </FilterBar>
      {projects.data?.truncated ? <p className="text-caption text-fg-muted">{PROJECTS_CUT}</p> : null}
      {clients?.truncated ? <p className="text-caption text-fg-muted">{CLIENTS_CUT}</p> : null}

      {summary ? (
        <div className="flex flex-col gap-1">
          <p className="text-body-sm text-fg-secondary tabular-nums">{summaryText(summary)}</p>
          <Alerts counts={summary.alerts} chosen={alert} onChoose={(next) => void setUrl({ alert: next })} />
        </div>
      ) : null}

      {list.error && !list.first ? (
        <ErrorState flat message={errorCopy(list.error, "Could not load the workload.")} onRetry={() => void list.reload()} />
      ) : list.loading ? (
        <SkeletonRows />
      ) : (
        <TeamTable
          people={list.items}
          isBesidePanel={url.person !== null}
          onOpen={(person) => void setUrl({ person })}
          empty={
            <EmptyState
              flat
              icon={<CodecArt name="empty-team" />}
              message={isFiltered ? "Nobody matches these filters." : "Nobody is in the team yet."}
              action={
                isFiltered ? (
                  <Button flat onClick={() => void setUrl(NO_FILTERS)}>
                    Clear filters
                  </Button>
                ) : undefined
              }
            />
          }
        />
      )}
      {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
    </div>
  );
}

/** What is wrong and with how many, each a filter. One that is about nobody is not there, unless it is on. */
function Alerts({
  counts,
  chosen,
  onChoose,
}: {
  counts: TeamSummary["alerts"];
  chosen: TeamAlert | null;
  onChoose: (alert: TeamAlert | null) => void;
}) {
  const shown = TEAM_ALERTS.filter((alert) => counts[alert] > 0 || alert === chosen);
  if (shown.length === 0) return null;
  return (
    <div role="group" aria-label="Alerts" className="-ml-2 flex flex-wrap items-center gap-1">
      {shown.map((alert) => {
        const isChosen = alert === chosen;
        return (
          <Button
            key={alert}
            flat
            size="sm"
            variant="ghost"
            aria-pressed={isChosen}
            onClick={() => onChoose(isChosen ? null : alert)}
            className={cn(isChosen && "bg-selected text-fg-strong underline underline-offset-4")}
          >
            <StatusMark status={ALERT[alert].status} />
            {`${ALERT[alert].label}: ${counts[alert]} ${counts[alert] === 1 ? "person" : "people"}`}
          </Button>
        );
      })}
    </div>
  );
}
