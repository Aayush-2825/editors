"use client";

import { useQuery } from "@tanstack/react-query";
import { ErrorState, Row, RowList, Section, SkeletonRows } from "@/components/ui";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { since } from "@/lib/since";
import { onReturn } from "@/lib/refetch-on-return";
import { Quiet } from "./home-widgets";
import { CodecIcon } from "@/components/icons/codec-icons";

const ROWS = 5;

/** What waits for review, read from the queue itself so that the two always agree. */
export function ReviewWaiting({ isMine }: { isMine: boolean }) {
  const queue = useQuery({
    queryKey: ["review-queue", "home", isMine],
    queryFn: ({ signal }) =>
      api.getReviewQueue({ view: "needs_review", limit: ROWS, ...(isMine ? { assigneeId: "me" } : {}) }, signal),
    staleTime: 0,
    ...onReturn,
  });
  return (
    <Section
      title="Waiting on review"
      icon={<CodecIcon name="status-waiting" className="size-4.5" />}
      count={queue.data?.counts.needs_review}
      action={{ label: "View all", href: isMine ? "/review?assignee=me" : "/review" }}
    >
      {queue.data ? (
        queue.data.items.length === 0 ? (
          <Quiet>Nothing is waiting for review.</Quiet>
        ) : (
          <RowList aria-label="Waiting on review">
            {queue.data.items.map(({ deliverableId, name, projectId, projectName, client, version, waitingSince }) => (
              <Row
                key={deliverableId}
                href={`/projects/${encodeURIComponent(projectId)}/videos/${encodeURIComponent(version.id)}`}
                title={
                  <span className="flex min-w-0 flex-col py-2">
                    <span className="truncate font-semibold text-fg-strong">{`${name} v${version.versionNumber}`}</span>
                    <span className="truncate text-caption text-fg-secondary">
                      {[client?.name, projectName].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                }
                meta={waitingSince ? since(waitingSince) : undefined}
              />
            ))}
          </RowList>
        )
      ) : queue.error ? (
        <ErrorState
          flat
          message={errorCopy(queue.error, "Could not load what waits for review.")}
          onRetry={() => void queue.refetch()}
        />
      ) : (
        <SkeletonRows rows={3} />
      )}
    </Section>
  );
}
