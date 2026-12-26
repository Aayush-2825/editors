"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { CircleCheckIcon } from "lucide-react";
import { REVIEW_QUEUE_VIEWS, type ReviewQueueItem, type ReviewQueueResponse, type ReviewQueueView } from "@repo/shared";
import { ROW_SHORTCUTS, ROWS_WHEN, ShortcutsButton } from "@/components/shell/shortcuts-button";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import {
  Button,
  DataTable,
  type DataTableColumn,
  EmptyState,
  ErrorState,
  FilterBar,
  LoadMore,
  MediaGlyph,
  PageHeader,
  Row,
  RowList,
  SegmentedControl,
  SkeletonRows,
  ThumbnailFrame,
} from "@/components/ui";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { dueText } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy } from "@/lib/reason-copy";
import { ago, isPast } from "@/lib/since";
import { useCursorList } from "@/lib/use-cursor-list";
import { useMinWidth } from "@/lib/use-min-width";
import { useRowKeys } from "@/lib/use-row-keys";
import { useStudioOnly } from "@/lib/use-studio-only";

const VIEWS: Record<ReviewQueueView, { label: string; empty: string }> = {
  needs_review: { label: "Needs review", empty: "Nothing is waiting for review." },
  revisions: { label: "Revisions", empty: "No video has changes to make." },
  ready_for_client: { label: "Ready for client", empty: "Nothing is ready to send to a client." },
  approved: { label: "Approved", empty: "No approved video is waiting to be delivered." },
  delivered: { label: "Delivered", empty: "Nothing has been delivered yet." },
};
const WAITING_ON = { client: "Client", team: "Team" } as const;

const URL_STATE = {
  view: parseAsStringLiteral(REVIEW_QUEUE_VIEWS).withDefault("needs_review"),
  /** `me`, `none` or a person. */
  assignee: parseAsString,
  client: parseAsString,
};

type QueueRow = ReviewQueueItem & { id: string };
const rowsOf = (page: ReviewQueueResponse): QueueRow[] => page.items.map((item) => ({ ...item, id: item.deliverableId }));

const hrefOf = (row: QueueRow) =>
  `/projects/${encodeURIComponent(row.projectId)}/videos/${encodeURIComponent(row.version.id)}`;
const placeOf = (row: QueueRow) => [row.client?.name, row.projectName].filter(Boolean).join(" · ");

/** Muted, so that it parts two words and is not read as a minus. */
const Dot = () => <span className="text-fg-muted">{" · "}</span>;

/** "Client · 3d ago". */
function Waiting({ row }: { row: QueueRow }) {
  const age = row.waitingSince ? ago(row.waitingSince) : null;
  return (
    <span className="whitespace-nowrap">
      {row.waitingOn ? WAITING_ON[row.waitingOn] : null}
      {row.waitingOn && age ? <Dot /> : null}
      {age ? <span className="text-fg-secondary">{age}</span> : null}
    </span>
  );
}

function Picture({ row }: { row: QueueRow }) {
  return (
    <span className="block w-16">
      {row.version.posterUrl ? <ThumbnailFrame flat src={row.version.posterUrl} /> : <MediaGlyph shape="video" />}
    </span>
  );
}

/** The list is in the order of this, so it always says something. */
function Due({ row }: { row: QueueRow }) {
  if (!row.dueAt) return <span className="text-fg-muted">No date</span>;
  const isLate = isPast(row.dueAt);
  return (
    <span className={cn(isLate && "text-status-urgent-fg")}>
      {`${dueText(row.dueAt)?.replace(/^Due /, "")}${isLate ? ", overdue" : ""}`}
    </span>
  );
}

const COLUMNS: DataTableColumn<QueueRow>[] = [
  { id: "picture", header: "Video", cell: (row) => <Picture row={row} />, className: "w-22" },
  {
    id: "name",
    header: "Name",
    // The row opens it too; the link has a tab stop of its own, and can go to a new tab.
    cell: (row) => (
      <Link href={hrefOf(row)} onClick={(event) => event.stopPropagation()} className="font-semibold text-fg-strong hover:underline">
        {row.name}
      </Link>
    ),
  },
  { id: "place", header: "Client and project", cell: placeOf },
  { id: "version", header: "Version", cell: (row) => <span className="font-mono text-mono">{`v${row.version.versionNumber}`}</span> },
  { id: "waiting", header: "Waiting on", cell: (row) => <Waiting row={row} /> },
  { id: "due", header: "Due", cell: (row) => <Due row={row} /> },
  { id: "assignee", header: "Assignee", cell: (row) => row.assignee?.name ?? <span className="text-fg-muted">Unassigned</span> },
];

/** `/review`: what waits for whom, over every project one can see (DESIGN_SYSTEM 6.5). */
export function ReviewQueuePage() {
  const { isStudio, workspace, hasFailed, retry } = useStudioOnly();
  if (hasFailed) {
    return (
      <AppStudioFrame mode="tenant" workspaceName="Studio" breadcrumbs={[{ label: "Review" }]} pageTitle="Review">
        <ErrorState flat message="Could not load the review queue." onRetry={retry} />
      </AppStudioFrame>
    );
  }
  return isStudio ? <ReviewQueue me={workspace?.actor.userId} /> : null;
}

function ReviewQueue({ me }: { me: string | undefined }) {
  const router = useRouter();
  const [url, setUrl] = useQueryStates(URL_STATE);
  const { view, assignee, client } = url;
  const list = useCursorList<ReviewQueueResponse, QueueRow>({
    queryKey: ["review-queue", view, assignee, client],
    fetchPage: (cursor, signal) =>
      api.getReviewQueue({ view, cursor, ...(assignee ? { assigneeId: assignee } : {}), ...(client ? { clientId: client } : {}) }, signal),
    itemsOf: rowsOf,
    isReadOnReturn: true,
  });
  const rows = React.useRef<HTMLDivElement>(null);
  useRowKeys(rows);
  const isWide = useMinWidth(1024);
  const { counts, facets } = list.first ?? {};
  const isFiltered = assignee !== null || client !== null;

  const empty = (
    <EmptyState
      flat
      icon={<CircleCheckIcon strokeWidth={ICON_STROKE} />}
      message={isFiltered ? "Nothing matches these filters." : VIEWS[view].empty}
      action={
        isFiltered ? (
          <Button flat variant="secondary" onClick={() => void setUrl({ assignee: null, client: null })}>
            Clear filters
          </Button>
        ) : undefined
      }
    />
  );

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName="Studio"
      breadcrumbs={[{ label: "Review" }]}
      pageTitle="Review"
      sidebar={{
        title: "Review",
        name: "the views",
        content: (
          <nav aria-label="Views and filters" className="flex flex-col gap-4 px-2">
            <Choices
              title="Views"
              value={view}
              options={REVIEW_QUEUE_VIEWS.map((value) => ({ value, label: VIEWS[value].label, count: counts?.[value] }))}
              onChoose={(next) => void setUrl({ view: next })}
            />
            <Choices
              title="Assigned"
              value={assignee}
              options={[
                { value: null, label: "Everyone" },
                { value: "me", label: "Me" },
                { value: "none", label: "Unassigned" },
                ...(facets?.assignees ?? []).filter(({ id }) => id !== me).map(({ id, name }) => ({ value: id, label: name })),
              ]}
              onChoose={(next) => void setUrl({ assignee: next })}
            />
            {facets?.clients.length ? (
              <Choices
                title="Clients"
                value={client}
                options={[{ value: null, label: "All clients" }, ...facets.clients.map(({ id, name }) => ({ value: id, label: name }))]}
                onChoose={(next) => void setUrl({ client: next })}
              />
            ) : null}
          </nav>
        ),
      }}
    >
      <div ref={rows} className="flex min-w-0 flex-col gap-4 pt-4">
        <PageHeader flat title={VIEWS[view].label} tools={<ShortcutsButton shortcuts={ROW_SHORTCUTS} when={ROWS_WHEN} />} />
        <FilterBar className="flex-nowrap overflow-x-auto lg:hidden">
          <SegmentedControl
            aria-label="View"
            options={REVIEW_QUEUE_VIEWS.map((value) => ({
              value,
              label: counts ? `${VIEWS[value].label} ${counts[value]}` : VIEWS[value].label,
            }))}
            value={view}
            onChange={(next) => void setUrl({ view: next })}
          />
        </FilterBar>
        {list.error && !list.first ? (
          <ErrorState flat message={errorCopy(list.error, "Could not load the review queue.")} onRetry={() => void list.reload()} />
        ) : list.loading ? (
          <SkeletonRows />
        ) : isWide ? (
          <DataTable
            caption={VIEWS[view].label}
            columns={COLUMNS}
            rows={list.items}
            getRowId={(row) => row.id}
            onRowActivate={(row) => router.push(hrefOf(row))}
            empty={empty}
            hasMore={list.hasMore}
            loadingMore={list.loadingMore}
            onLoadMore={list.loadMore}
          />
        ) : list.items.length === 0 ? (
          empty
        ) : (
          <div className="flex flex-col gap-3">
            <RowList aria-label={VIEWS[view].label}>
              {list.items.map((row) => (
                <Row
                  key={row.id}
                  href={hrefOf(row)}
                  leading={<Picture row={row} />}
                  title={
                    <span className="flex min-w-0 flex-col py-2">
                      <span className="truncate font-semibold">{`${row.name} v${row.version.versionNumber}`}</span>
                      <span className="truncate text-caption text-fg-secondary">{placeOf(row)}</span>
                      <span className="truncate text-caption text-fg-secondary">
                        <Due row={row} />
                        {row.waitingOn || row.waitingSince ? (
                          <>
                            <Dot />
                            <Waiting row={row} />
                          </>
                        ) : null}
                        {row.assignee ? (
                          <>
                            <Dot />
                            {row.assignee.name}
                          </>
                        ) : null}
                      </span>
                    </span>
                  }
                />
              ))}
            </RowList>
            {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
          </div>
        )}
      </div>
    </AppStudioFrame>
  );
}

/** A heading and what may be chosen under it, one at a time. */
function Choices<T extends string | null>({
  title,
  value,
  options,
  onChoose,
}: {
  title: string;
  value: NoInfer<T>;
  options: readonly { value: T; label: string; count?: number }[];
  onChoose: (value: T) => void;
}) {
  const id = React.useId();
  return (
    <div className="flex flex-col gap-1">
      <h2 id={id} className="px-2 text-caption text-fg-muted">
        {title}
      </h2>
      <ul aria-labelledby={id}>
        {options.map((option) => {
          const isChosen = option.value === value;
          return (
            <li key={option.value ?? ""}>
              <button
                type="button"
                aria-current={isChosen || undefined}
                onClick={() => onChoose(option.value)}
                className={cn(
                  "flex min-h-control-flat w-full items-center gap-2 px-2 text-left text-body-sm pointer-coarse:min-h-11",
                  isChosen ? "bg-selected text-fg-strong" : "text-fg-secondary hover:bg-raised hover:text-fg-strong",
                )}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>{" "}
                {option.count === undefined ? null : <span className="tabular-nums">{option.count}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
