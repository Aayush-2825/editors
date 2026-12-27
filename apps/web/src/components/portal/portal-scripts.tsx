"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { OUTSIDE_SCRIPT_STATUS } from "@/components/review/script-outside";
import { ErrorState } from "@/components/ui/error-state";
import { Row, RowList } from "@/components/ui/row-list";
import { api } from "@/lib/api-client";
import { useCopy } from "@/lib/use-copy";
import { fetchAll } from "@/lib/use-cursor-list";

/** The scripts a client may open, each at its newest shown version. Nothing where there is none. */
export function PortalScripts() {
  const { errorCopy } = useCopy();
  const read = useQuery({
    queryKey: ["portal", "scripts"],
    queryFn: async () =>
      (
        await fetchAll(
          (page) => api.listPortalScripts(page),
          (page) => page.scripts,
        )
      ).items,
    staleTime: 0,
  });
  if (read.error) return <ErrorState flat message={errorCopy(read.error, "Your scripts could not be loaded.")} onRetry={() => void read.refetch()} />;
  if (!read.data?.length) return null;
  return (
    <section aria-label="Scripts" className="flex flex-col gap-3">
      <h2 className="text-section text-fg-strong">Scripts</h2>
      <RowList aria-label="Scripts">
        {read.data.map((script) => (
          <Row
            key={script.id}
            title={script.title}
            href={`/portal/scripts/${encodeURIComponent(script.id)}`}
            meta={[script.project?.name, `v${script.versionNumber}`, OUTSIDE_SCRIPT_STATUS[script.reviewStatus].label].filter(Boolean).join(" · ")}
          />
        ))}
      </RowList>
    </section>
  );
}
