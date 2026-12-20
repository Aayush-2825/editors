"use client";

import * as React from "react";
import type { ProjectAccessRequestView } from "@repo/shared";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/data-table";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { useCursorList } from "@/lib/use-cursor-list";

const fetchPage = (cursor: string | undefined, signal: AbortSignal) =>
  api.listProjectAccessRequests(undefined, { cursor }, signal);
const itemsOf = (page: { requests: ProjectAccessRequestView[] }) => page.requests;

/** Editors waiting for a project. The page shows it to those who manage projects. */
export function AccessRequestsPanel({ onApproved }: { onApproved?: () => void }) {
  const [deciding, setDeciding] = React.useState<string | null>(null);
  const { push } = useToast();
  const { items: requests, hasMore, loadMore, loadingMore, reload, error } = useCursorList({
    queryKey: ["project-access-requests"],
    fetchPage,
    itemsOf,
  });

  React.useEffect(() => {
    if (error) push({ message: errorCopy(error), tone: "urgent" });
  }, [error, push]);

  const decide = async (request: ProjectAccessRequestView, decision: "approve" | "decline") => {
    setDeciding(request.id);
    try {
      await api.decideProjectAccessRequest(request.id, { decision, expectedRowVersion: request.rowVersion });
      push({ message: decision === "approve" ? "Access granted." : "Request declined.", tone: "success" });
      if (decision === "approve") onApproved?.();
    } catch (error) {
      push({ message: errorCopy(error), tone: "urgent" });
    } finally {
      // Either way the list may have moved on.
      void reload();
      setDeciding(null);
    }
  };

  if (requests.length === 0 && !hasMore) return null;
  return (
    <section aria-label="Access requests" className="rounded-well border border-subtle bg-surface">
      <h2 className="border-b border-subtle px-4 py-2 text-caption text-fg-muted">Access requests</h2>
      <ul>
        {requests.map((request) => (
          <li
            key={request.id}
            className="flex flex-col gap-2 border-b border-subtle px-4 py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 text-body text-fg-primary">
              <p>
                <span>{request.user.name}</span>
                <span className="text-fg-muted"> · </span>
                <span>{request.project.name}</span>
              </p>
              {request.message ? <p className="break-words text-fg-secondary">{request.message}</p> : null}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button size="sm" inert={deciding !== null} onClick={() => void decide(request, "approve")}>
                Approve
              </Button>
              <Button
                size="sm"
                variant="secondary"
                inert={deciding !== null}
                onClick={() => void decide(request, "decline")}
              >
                Decline
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {hasMore ? (
        <div className="p-2">
          <LoadMore loading={loadingMore} onClick={loadMore} />
        </div>
      ) : null}
    </section>
  );
}
