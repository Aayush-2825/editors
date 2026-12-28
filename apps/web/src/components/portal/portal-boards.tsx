"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "@/components/ui/error-state";
import { Row, RowList } from "@/components/ui/row-list";
import { CLIENT_REVIEW_STATUS } from "@/lib/review-status";
import { boardApi } from "@/lib/storyboard-api";
import { useCopy } from "@/lib/use-copy";
import { fetchAll } from "@/lib/use-cursor-list";

/** The storyboards a client may open, each at its newest shown version. Nothing where there is none. */
export function PortalBoards() {
  const { errorCopy } = useCopy();
  const read = useQuery({
    queryKey: ["portal", "boards"],
    queryFn: async () => (await fetchAll((page) => boardApi.portalList(page), (page) => page.storyboards)).items,
    staleTime: 0,
  });
  if (read.error) return <ErrorState flat message={errorCopy(read.error, "Your storyboards could not be loaded.")} onRetry={() => void read.refetch()} />;
  if (!read.data?.length) return null;
  return (
    <section aria-label="Storyboards" className="flex flex-col gap-3">
      <h2 className="text-section text-fg-strong">Storyboards</h2>
      <RowList aria-label="Storyboards">
        {read.data.map((board) => (
          <Row
            key={board.id}
            title={board.title}
            href={`/portal/storyboards/${encodeURIComponent(board.id)}`}
            meta={[board.project?.name, `v${board.versionNumber}`, CLIENT_REVIEW_STATUS[board.reviewStatus].label].filter(Boolean).join(" · ")}
          />
        ))}
      </RowList>
    </section>
  );
}
