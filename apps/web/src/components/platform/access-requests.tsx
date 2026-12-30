"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import type { AccessRequestStatus } from "@repo/shared";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { ErrorState } from "@/components/ui/error-state";
import { Section } from "@/components/ui/section";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { day } from "./status";
import { PLATFORM, useCommand } from "./use-command";
import { CodecIcon } from "@/components/icons/codec-icons";

const DECISIONS: { status: AccessRequestStatus; label: string }[] = [
  { status: "approved", label: "Approve" },
  { status: "rejected", label: "Reject" },
  { status: "archived", label: "Archive" },
];

/** Requests from the public site. Approving records the decision; the workspace is made apart. */
export function AccessRequests() {
  const command = useCommand();
  const requests = useQuery({ queryKey: [...PLATFORM, "access-requests"], queryFn: () => api.listAccessRequests(), staleTime: 0 });
  const rows = requests.data?.accessRequests;
  return (
    <Section title="Access requests" icon={<CodecIcon name="access-requests" />} count={rows?.filter(({ status }) => status === "pending").length} divided>
      {requests.error ? (
        <ErrorState flat message={errorCopy(requests.error, "The requests could not be loaded.")} onRetry={() => void requests.refetch()} />
      ) : !rows ? (
        <SkeletonRows />
      ) : rows.length === 0 ? (
        <p className="text-body-sm text-fg-muted">No requests yet.</p>
      ) : (
        <ul>
          {rows.map((request) => (
            <li key={request.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-subtle py-2 first:border-t-0">
              <div className="min-w-0">
                <p className="text-body-sm font-semibold break-words text-fg-strong">{request.agencyName}</p>
                <p className="text-caption break-all text-fg-muted">
                  {`${request.name} · ${request.email} · ${request.buyingRoute} · team of ${request.teamSize} · ${day(request.createdAt)}`}
                </p>
              </div>
              {request.status === "pending" ? (
                <div className="flex flex-wrap gap-1">
                  {DECISIONS.map(({ status, label }) => (
                    <ConfirmButton
                      flat
                      size="sm"
                      variant={status === "rejected" ? "destructive" : "secondary"}
                      key={status}
                      label={label}
                      confirmLabel={`Confirm: ${label.toLowerCase()} ${request.agencyName}`}
                      loading={command.busy}
                      onConfirm={async () => {
                        await command.run(
                          { request: request.id, status },
                          () => api.updateAccessRequest(request.id, { status }),
                          `${request.agencyName} is marked ${status}.`,
                        );
                      }}
                    />
                  ))}
                </div>
              ) : (
                <span className="text-body-sm text-fg-secondary">{request.status}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
