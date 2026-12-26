"use client";

import * as React from "react";
import { cn } from "@/lib/cn";
import { Button } from "./button";
import { ErrorState } from "./error-state";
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

/**
 * With `onRowActivate` it is a `grid`: one row is in the tab order, the last one that had
 * the focus; the arrows, Home and End move between them and Enter activates. A link or a
 * button in a cell has its own tab stop and keeps its own keys. A link that gives up its
 * click with `preventDefault` leaves it to the row. Without it, it is a table to be read.
 */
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
  const [lastId, setLastId] = React.useState<string | null>(null);

  const focusRow = (index: number) => {
    const list = bodyRef.current?.querySelectorAll<HTMLTableRowElement>("tr[data-row]");
    list?.[Math.max(0, Math.min(index, (list?.length ?? 1) - 1))]?.focus();
  };

  if (error) {
    // eslint-disable-next-line codec/no-raw-error-message -- a prop: the caller passes fixed copy
    return <ErrorState flat message={error.message} requestId={error.requestId} onRetry={error.onRetry} />;
  }

  if (loading) return <SkeletonRows />;
  if (rows.length === 0) return <>{empty ?? null}</>;

  // The row that had the focus may have left the list.
  const stop = Math.max(0, rows.findIndex((row) => getRowId(row) === lastId));
  const rowProps = (row: Row, index: number): React.ComponentProps<"tr"> => {
    if (!onRowActivate) return {};
    const to: Record<string, number> = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: rows.length - 1 };
    return {
      tabIndex: index === stop ? 0 : -1,
      onFocus: () => setLastId(getRowId(row)),
      onClick: () => onRowActivate(row),
      onKeyDown: (event) => {
        // From inside a cell, or from the menu or dialog that was opened there: not the row's.
        if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const next = to[event.key];
        if (next === undefined && event.key !== "Enter") return;
        event.preventDefault();
        if (next === undefined) onRowActivate(row);
        else focusRow(next);
      },
    };
  };

  return (
    <div className={cn("flex flex-col gap-3", className)} data-density={density}>
      {/* The padding keeps what takes the focus clear of the head, which stays above the rows. */}
      <div className="max-h-full scroll-pt-10 overflow-auto">
        <table role={onRowActivate ? "grid" : undefined} className="w-full border-separate border-spacing-0 text-body-sm text-fg-primary">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {columns.map((col) => (
                <th
                  key={col.id}
                  scope="col"
                  className={cn(
                    "sticky top-0 z-10 border-b border-subtle bg-chrome px-2 py-2 text-left text-caption whitespace-nowrap text-fg-secondary",
                    col.numeric && "text-right",
                    col.hideOnMobile && "max-md:hidden",
                    // With its cells, or a column that stands further in would not stand under its name.
                    col.className,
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
                data-row={onRowActivate ? "" : undefined}
                {...rowProps(row, index)}
                className={cn(
                  "-outline-offset-2",
                  density === "compact" ? "h-11" : "h-14",
                  onRowActivate && "cursor-pointer hover:bg-raised focus-visible:bg-raised",
                )}
              >
                {columns.map((col) => (
                  <td
                    key={col.id}
                    className={cn(
                      "border-b border-subtle px-2 align-middle",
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
      {hasMore ? <LoadMore flat loading={loadingMore} onClick={onLoadMore} /> : null}
    </div>
  );
}
