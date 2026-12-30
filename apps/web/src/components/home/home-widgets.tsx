"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PersonRow, personHref, TeamTable, workOf } from "@/components/team/team-table";
import { flatButtonVariants, Row, RowList, Section } from "@/components/ui";
import { cn } from "@/lib/cn";
import { dueText, taskHref } from "@/lib/hierarchy";
import type { HomeData, HomeTask } from "@/lib/home-wire";
import { storageSize, storageUsed } from "@/lib/money";
import { isPast, since } from "@/lib/since";
import type { TeamPerson } from "@/lib/team-wire";
import { CodecIcon } from "@/components/icons/codec-icons";

const ATTENTION_ROWS = 3;
const WORKLOAD = "/team?tab=workload";

export const Quiet = ({ children }: { children: React.ReactNode }) => <p className="text-body-sm text-fg-muted">{children}</p>;

/** Opens the work of a person on the Team page. */
function useOpenPerson() {
  const router = useRouter();
  return (userId: string) => router.push(personHref(userId));
}

const quietSince = ({ lastActivityAt }: TeamPerson) =>
  lastActivityAt ? `inactive, last active ${since(lastActivityAt)} ago` : "inactive, never active yet";

/** The few to talk to first: who is late, then who has gone quiet. */
export function NeedsAttention({ data: { overdue, inactive } }: { data: HomeData["needs_attention"] }) {
  const open = useOpenPerson();
  const people = [...new Map([...overdue, ...inactive].map((person) => [person.userId, person])).values()];
  const alert = overdue.length > 0 ? "overdue" : "inactive";
  return (
    <Section
      title="Needs attention"
      icon={<CodecIcon name={people.length === 0 ? "status-done" : "status-overdue"} className="size-4.5" />}
      action={people.length > ATTENTION_ROWS ? { label: "View all", href: `${WORKLOAD}&alert=${alert}` } : undefined}
    >
      {people.length === 0 ? (
        <Quiet>All clear: nobody is late or inactive.</Quiet>
      ) : (
        <RowList aria-label="People who need attention">
          {people.slice(0, ATTENTION_ROWS).map((person) => (
            <PersonRow
              key={person.userId}
              person={person}
              note={[workOf(person), person.inactive ? quietSince(person) : null].filter(Boolean).join(" · ")}
              onOpen={open}
            />
          ))}
        </RowList>
      )}
    </Section>
  );
}

/** Numbers with their names: three in a line on a phone, so that no line is shorter than another, and one line above that. */
function Figures({ figures }: { figures: readonly { label: string; value: string | number; isUrgent?: boolean }[] }) {
  return (
    <dl className="grid grid-cols-3 gap-x-3 gap-y-4 sm:flex sm:flex-wrap sm:gap-x-10">
      {figures.map(({ label, value, isUrgent = false }) => (
        <div key={label} className="flex min-w-0 flex-col-reverse justify-end sm:min-w-20">
          <dt className="text-caption text-fg-secondary">{label}</dt>
          <dd className={cn("text-h2 tabular-nums", isUrgent ? "text-status-urgent-fg" : "text-fg-strong")}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function KpiSummary({ data }: { data: HomeData["kpi_summary"] }) {
  return (
    <Section title="Team at a glance">
      <Figures
        figures={[
          { label: "People", value: data.people },
          { label: "In progress", value: data.inProgress },
          { label: "In review", value: data.inReview },
          { label: "Overdue", value: data.overdue, isUrgent: data.overdue > 0 },
          { label: "Due soon", value: data.dueSoon },
          { label: "Delivered this week", value: data.deliveredThisWeek },
        ]}
      />
    </Section>
  );
}

export function TeamWidget({ data: { people, total } }: { data: HomeData["team_table"] }) {
  const open = useOpenPerson();
  return (
    <Section title="Team" count={total} action={{ label: "View all", href: WORKLOAD }}>
      <TeamTable people={people} onOpen={open} />
      {total <= 1 ? (
        <div className="flex flex-wrap items-center gap-3">
          <Quiet>Nobody else is here yet.</Quiet>
          <Link href="/team" className={flatButtonVariants({ variant: "secondary" })}>
            Invite your team
          </Link>
        </div>
      ) : null}
    </Section>
  );
}

function TaskRows({ label, tasks, empty }: { label: string; tasks: readonly HomeTask[]; empty: string }) {
  if (tasks.length === 0) return <Quiet>{empty}</Quiet>;
  return (
    <RowList aria-label={label}>
      {tasks.map(({ taskId, title, projectId, projectName, dueAt }) => {
        const isLate = dueAt !== null && isPast(dueAt);
        return (
          <Row
            key={taskId}
            href={taskHref(projectId, taskId)}
            title={
              <span className="flex min-w-0 flex-col py-2">
                <span className="truncate font-semibold text-fg-strong">{title}</span>
                <span className="truncate text-caption text-fg-secondary">
                  {projectName}
                  {dueAt ? (
                    <span className={cn(isLate && "text-status-urgent-fg")}>{` · ${dueText(dueAt) ?? ""}${isLate ? ", overdue" : ""}`}</span>
                  ) : null}
                </span>
              </span>
            }
          />
        );
      })}
    </RowList>
  );
}

export const ClipsNeedingRevision = ({ data }: { data: HomeData["clips_needing_revision"] }) => (
  <Section title="Changes to make">
    <TaskRows label="Changes to make" tasks={data.tasks} empty="No changes to make." />
  </Section>
);

export const DueThisWeek = ({ data }: { data: HomeData["due_this_week"] }) => (
  <Section title="Due this week" icon={<CodecIcon name="due" className="size-4.5" />}>
    <TaskRows label="Due this week" tasks={data.tasks} empty="Nothing is due this week." />
  </Section>
);

export const MyTasks = ({ data }: { data: HomeData["my_tasks"] }) => (
  <Section
    title="My tasks"
    count={data.workload}
    action={{ label: "View all", href: `/tasks?assignee=${encodeURIComponent(data.userId)}` }}
  >
    <TaskRows label="My tasks" tasks={data.tasks} empty="No open tasks." />
  </Section>
);

/** Without a symbol: Home is not told the currency, which Payouts shows. */
const amount = (cents: number) => (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const MyEarnings = ({ data }: { data: HomeData["my_earnings"] }) => (
  <Section title="My earnings" action={{ label: "Payouts", href: "/payouts" }}>
    <Figures
      figures={[
        { label: "Owed now", value: amount(data.owedNowCents) },
        { label: "Approved this month", value: amount(data.approvedThisMonthCents) },
        { label: "Earned in all", value: amount(data.totalEarnedCents) },
      ]}
    />
    <Quiet>In the currency you are paid in.</Quiet>
  </Section>
);

/** DESIGN_SYSTEM 6.8: informative, attention from 80%, urgent from 95%. */
const meterFill = (percent: number) => (percent >= 95 ? "bg-status-urgent" : percent >= 80 ? "bg-status-attention" : "bg-status-info");

export function StorageMeter({ data: { usedBytes, quotaBytes } }: { data: HomeData["storage_meter"] }) {
  const percent = quotaBytes > 0 ? Math.round((usedBytes / quotaBytes) * 100) : 0;
  const width = Math.min(percent, 100);
  return (
    <Section title="Storage" icon={<CodecIcon name="meter" className="size-4.5" />} action={{ label: "Billing and storage", href: "/settings/billing" }}>
      <p className="text-body-sm text-fg-primary tabular-nums">{`${storageUsed(usedBytes, quotaBytes)} · ${percent}% used`}</p>
      <div
        role="meter"
        aria-label="Storage used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={width}
        aria-valuetext={`${percent}%`}
        className="h-1 bg-selected"
      >
        <div className={cn("h-full", meterFill(percent))} style={{ width: `${width}%` }} />
      </div>
      <Figures
        figures={[
          { label: "Used", value: storageSize(usedBytes) },
          { label: "Free", value: storageSize(Math.max(quotaBytes - usedBytes, 0)) },
          { label: "In your plan", value: storageSize(quotaBytes) },
        ]}
      />
    </Section>
  );
}
