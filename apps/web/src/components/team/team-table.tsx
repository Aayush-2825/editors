"use client";

import * as React from "react";
import Link from "next/link";
import { DataTable, Initial, Row, RowList, StatusLabel, type DataTableColumn } from "@/components/ui";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/hierarchy";
import { roleLabel } from "@/lib/role-label";
import { ago, since } from "@/lib/since";
import type { TeamPerson } from "@/lib/team-wire";
import { useMinWidth } from "@/lib/use-min-width";

export const personHref = (userId: string) => `/team?tab=workload&person=${encodeURIComponent(userId)}`;

const Late = ({ count }: { count: number }) => (
  <span className={cn(count > 0 && "font-semibold text-status-urgent-fg")}>{count}</span>
);
const Inactive = () => <StatusLabel status="attention" label="Inactive" />;

const columnsOf = (when: (iso: string) => string): DataTableColumn<TeamPerson>[] => [
  {
    id: "name",
    header: "Name",
    // The row opens it here; the link is for a new tab.
    cell: ({ userId, name }) => (
      <span className="flex min-w-0 items-center gap-2">
        <Initial name={name} />
        <Link
          href={personHref(userId)}
          tabIndex={-1}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey) event.stopPropagation();
            else event.preventDefault();
          }}
          className="truncate font-semibold text-fg-strong hover:underline"
        >
          {name}
        </Link>
      </span>
    ),
  },
  { id: "role", header: "Role", cell: ({ role }) => roleLabel(role) },
  { id: "inProgress", header: "In progress", numeric: true, cell: ({ inProgress }) => inProgress },
  { id: "inReview", header: "In review", numeric: true, cell: ({ inReview }) => inReview },
  { id: "overdue", header: "Overdue", numeric: true, cell: ({ overdue }) => <Late count={overdue} /> },
  { id: "dueSoon", header: "Due soon", numeric: true, cell: ({ dueSoon }) => dueSoon },
  { id: "delivered", header: "Delivered this week", numeric: true, cell: ({ deliveredThisWeek }) => deliveredThisWeek },
  { id: "workload", header: "Open tasks", numeric: true, cell: ({ workload }) => workload },
  {
    id: "lastActivity",
    header: "Last active",
    className: "pl-6",
    cell: ({ lastActivityAt, inactive }) => (
      <span className="flex items-center gap-3 whitespace-nowrap">
        <span>{lastActivityAt ? when(lastActivityAt) : "Never"}</span>
        {inactive ? <Inactive /> : null}
      </span>
    ),
  },
];
const COLUMNS = columnsOf((iso) => `${since(iso)} ago`);
/** Beside an open panel there is no room for every number, and the panel has those left out. */
const FEWER = columnsOf(ago).filter(({ id }) => id !== "dueSoon" && id !== "delivered");

/** What a person has on, in a line: only what there is any of. */
export const workOf = ({ workload, overdue, dueSoon }: TeamPerson) =>
  [
    plural(workload, "open task"),
    overdue > 0 ? `${overdue} overdue` : null,
    dueSoon > 0 ? `${dueSoon} due soon` : null,
  ]
    .filter(Boolean)
    .join(" · ");

/** A person in a list, or below 1024px in place of a line of the table. */
export function PersonRow({ person, note, onOpen }: { person: TeamPerson; note?: string; onOpen: (userId: string) => void }) {
  return (
    <Row
      onSelect={() => onOpen(person.userId)}
      leading={<Initial name={person.name} />}
      title={
        <span className="flex min-w-0 flex-col py-2">
          <span className="truncate font-semibold text-fg-strong">{person.name}</span>
          <span className={cn("truncate text-caption", person.overdue > 0 ? "text-status-urgent-fg" : "text-fg-secondary")}>
            {note ?? workOf(person)}
          </span>
        </span>
      }
      meta={person.inactive && note === undefined ? <Inactive /> : undefined}
    />
  );
}

export interface TeamTableProps {
  people: readonly TeamPerson[];
  onOpen: (userId: string) => void;
  empty?: React.ReactNode;
  /** A person is open: beside the table from 1280px, over it below that (`PagePanel`). */
  isBesidePanel?: boolean;
}

/** The team, a person a line. */
export function TeamTable({ people, onOpen, empty, isBesidePanel = false }: TeamTableProps) {
  const isWide = useMinWidth(1024);
  const hasPanelBeside = useMinWidth(1280) && isBesidePanel;
  if (people.length === 0) return <>{empty}</>;
  if (isWide) {
    return (
      <DataTable
        caption="Workload of the team"
        columns={hasPanelBeside ? FEWER : COLUMNS}
        rows={people}
        getRowId={(person) => person.userId}
        onRowActivate={(person) => onOpen(person.userId)}
      />
    );
  }
  return (
    <RowList aria-label="Workload of the team">
      {people.map((person) => (
        <PersonRow key={person.userId} person={person} onOpen={onOpen} />
      ))}
    </RowList>
  );
}
