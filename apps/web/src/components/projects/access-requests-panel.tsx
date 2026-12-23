"use client";

import * as React from "react";
import type { ProjectAccessRequestView } from "@repo/shared";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/data-table";
import { Section } from "@/components/ui/section";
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
    <Section title="Access requests" count={hasMore ? undefined : requests.length}>
      <ul className="divide-y divide-subtle">
        {requests.map((request) => (
          <li
            key={request.id}
            className="flex flex-col gap-2 px-2 py-2 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 text-body-sm text-fg-primary">
              <p className="flex flex-wrap gap-x-4">
                <span className="font-semibold">{request.user.name}</span>
                <span>{request.project.name}</span>
              </p>
              {request.message ? <p className="break-words text-fg-secondary">{request.message}</p> : null}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button flat size="sm" inert={deciding !== null} onClick={() => void decide(request, "approve")}>
                Approve
              </Button>
              <Button
                flat
                size="sm"
                variant="ghost"
                inert={deciding !== null}
                onClick={() => void decide(request, "decline")}
              >
                Decline
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {hasMore ? <LoadMore flat loading={loadingMore} onClick={loadMore} /> : null}
    </Section>
  );
}
