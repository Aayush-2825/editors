"use client";

/** The audit log (B8), newest first. The server decides which rows and which names a person gets. */
import * as React from "react";
import Link from "next/link";
import { HistoryIcon } from "lucide-react";
import type { AuditLogEntry } from "@repo/shared";
import { LoadMore } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api } from "@/lib/api-client";
import { auditActor, auditDetail, auditDid, auditHref, auditTargetName, standsAlone } from "@/lib/audit-copy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy } from "@/lib/reason-copy";
import { useCursorList } from "@/lib/use-cursor-list";

const entriesOf = (page: { auditLogs: AuditLogEntry[] }) => page.auditLogs;
const when = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

export function AuditList() {
  const list = useCursorList({
    queryKey: ["audit-logs"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.pageAuditLogs(cursor, signal),
    itemsOf: entriesOf,
  });
  if (list.error && !list.first) {
    return <ErrorState flat message={errorCopy(list.error, "The audit log could not be loaded.")} onRetry={() => void list.reload()} />;
  }
  if (list.loading) return <SkeletonRows />;
  if (list.items.length === 0) {
    return <EmptyState flat icon={<HistoryIcon strokeWidth={ICON_STROKE} />} message="Nothing has happened yet." />;
  }
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label="Audit log" className="divide-y divide-subtle">
        {list.items.map((entry) => (
          <AuditRow key={entry.id} entry={entry} />
        ))}
      </ul>
      {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
    </div>
  );
}

function AuditRow({ entry }: { entry: AuditLogEntry }) {
  const href = auditHref(entry.target);
  const name = auditTargetName(entry.target);
  const detail = auditDetail(entry);
  return (
    <li className="flex flex-col gap-0.5 py-2">
      <p className="text-body-sm break-words text-fg-primary">
        <span className="font-semibold text-fg-strong">{auditActor(entry.actor)}</span> {auditDid(entry.action, entry.target.type)}
        {standsAlone(entry.action) ? null : (
          <>
            {" "}
            {href ? (
              <Link href={href} className="font-semibold text-fg-strong underline-offset-2 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
                {name}
              </Link>
            ) : (
              name
            )}
          </>
        )}
      </p>
      <p className="text-caption text-fg-muted">
        <time dateTime={entry.createdAt}>{when.format(new Date(entry.createdAt))}</time>
        {detail ? ` · ${detail}` : null}
      </p>
    </li>
  );
}
