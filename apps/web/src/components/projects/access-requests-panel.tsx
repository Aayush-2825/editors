"use client";

import * as React from "react";
import type { ProjectAccessRequestView } from "@repo/shared";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";

/** Editors waiting for a project. The page shows it to those who manage projects. */
export function AccessRequestsPanel({ onApproved }: { onApproved?: () => void }) {
  const [requests, setRequests] = React.useState<ProjectAccessRequestView[]>([]);
  const [deciding, setDeciding] = React.useState<string | null>(null);
  const [version, reload] = React.useReducer((count: number) => count + 1, 0);
  const { push } = useToast();

  React.useEffect(() => {
    let active = true;
    api
      .listProjectAccessRequests()
      .then((res) => active && setRequests(res.requests))
      .catch((error) => active && push({ message: errorCopy(error), tone: "urgent" }));
    return () => {
      active = false;
    };
  }, [version, push]);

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
      reload();
      setDeciding(null);
    }
  };

  if (requests.length === 0) return null;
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
    </section>
  );
}
