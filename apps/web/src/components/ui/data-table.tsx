"use client";

import * as React from "react";
import { cn } from "@/lib/cn";
import { Button } from "./button";
import { SkeletonRows } from "./skeleton";

export interface DataTableColumn<Row> {
  id: string;
  header: string;
  cell: (row: Row) => React.ReactNode;
  /** Right-aligned, tabular figures. Use for money, counts, durations. */
  numeric?: boolean;
  /** Hidden below 768px when stacked rows would be too busy. */
  hideOnMobile?: boolean;
  className?: string;
}

export interface DataTableError {
  message: string;
  requestId?: string;
  onRetry?: () => void;
}

export interface DataTableProps<Row> {
  columns: readonly DataTableColumn<Row>[];
  rows: readonly Row[];
  getRowId: (row: Row) => string;
  /** Visible label for assistive tech. */
  caption: string;
  density?: "compact" | "comfortable";
  onRowActivate?: (row: Row) => void;
  loading?: boolean;
  error?: DataTableError;
  empty?: React.ReactNode;
  /** Cursor pagination: "Load more", never infinite scroll. */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  className?: string;
}

/** The one control of cursor pagination, under a table or a list. */
export function LoadMore({ loading, onClick, flat = false }: { loading?: boolean; onClick?: () => void; flat?: boolean }) {
  return (
    <div className="flex justify-center">
      <Button flat={flat} variant="secondary" size="sm" loading={loading} onClick={onClick}>
        Load more
      </Button>
    </div>
  );
}

/** Row focus moves with the arrow keys, Home and End; Enter activates. */
export function DataTable<Row>({
  columns,
  rows,
  getRowId,
  caption,
  density = "compact",
  onRowActivate,
  loading,
  error,
  empty,
  hasMore,
  loadingMore,
  onLoadMore,
  className,
}: DataTableProps<Row>) {
  const bodyRef = React.useRef<HTMLTableSectionElement>(null);

  const focusRow = (index: number) => {
    const list = bodyRef.current?.querySelectorAll<HTMLTableRowElement>("tr[data-row]");
    list?.[Math.max(0, Math.min(index, (list?.length ?? 1) - 1))]?.focus();
  };

  if (error) {
    return (
      <div role="alert" className="rounded-well border border-status-urgent bg-status-urgent-tint p-4 text-body-sm text-status-urgent-fg">
        {/* eslint-disable-next-line codec/no-raw-error-message -- a prop: the caller passes fixed copy */}
        <p>{error.message}</p>
        {error.requestId ? (
          <p className="mt-1 font-mono text-mono text-fg-secondary">Request {error.requestId}</p>
        ) : null}
        {error.onRetry ? (
          <Button className="mt-3" variant="secondary" size="sm" onClick={error.onRetry}>
            Retry
          </Button>
        ) : null}
      </div>
    );
  }

  if (loading) return <SkeletonRows />;
  if (rows.length === 0) return <>{empty ?? null}</>;

  return (
    <div className={cn("flex flex-col gap-3", className)} data-density={density}>
      <div className="max-h-full overflow-auto rounded-well">
        <table className="w-full border-separate border-spacing-0 text-body">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {columns.map((col) => (
                <th
                  key={col.id}
                  scope="col"
                  className={cn(
                    "sticky top-0 z-10 border-b border-subtle bg-surface px-3 py-2 text-left text-caption text-fg-muted",
                    col.numeric && "text-right",
                    col.hideOnMobile && "max-md:hidden",
                  )}
                >
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody ref={bodyRef}>
            {rows.map((row, index) => (
              <tr
                key={getRowId(row)}
                data-row=""
                tabIndex={index === 0 ? 0 : -1}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    focusRow(index + 1);
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    focusRow(index - 1);
                  } else if (event.key === "Home") {
                    event.preventDefault();
                    focusRow(0);
                  } else if (event.key === "End") {
                    event.preventDefault();
                    focusRow(rows.length - 1);
                  } else if (event.key === "Enter" && onRowActivate) {
                    event.preventDefault();
                    onRowActivate(row);
                  }
                }}
                onClick={onRowActivate ? () => onRowActivate(row) : undefined}
                className={cn(
                  "group -outline-offset-2",
                  density === "compact" ? "h-11" : "h-14",
                  onRowActivate && "cursor-pointer hover:bg-raised focus-visible:bg-raised",
                )}
              >
                {columns.map((col) => (
                  <td
                    key={col.id}
                    className={cn(
                      "border-b border-subtle px-3 align-middle",
                      col.numeric && "text-right tabular-nums",
                      col.hideOnMobile && "max-md:hidden",
                      col.className,
                    )}
                  >
                    {col.cell(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hasMore ? <LoadMore loading={loadingMore} onClick={onLoadMore} /> : null}
    </div>
  );
}
