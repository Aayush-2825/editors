"use client";

import Link from "next/link";
import { DownloadButton } from "@/components/review/download-button";
import { Section } from "@/components/ui/section";
import { api, type ClientDeliverableRow, type ClientVersionRow } from "@/lib/api-client";
import { watchHref } from "@/lib/portal";

export interface FinalFilesProps {
  /** What is approved or delivered. */
  deliverables: readonly ClientDeliverableRow[];
  /** The current version of each. */
  versions: readonly ClientVersionRow[];
  projectName: (projectId: string) => string;
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** "Approved and delivered": every row has a download, or says why there is none (DESIGN_SYSTEM 6.7). */
export function FinalFiles({ deliverables, versions, projectName }: FinalFilesProps) {
  return (
    <Section title="Approved and delivered" count={deliverables.length}>
      {deliverables.length === 0 ? (
        <p className="text-body text-fg-secondary">Videos you approve will be listed here.</p>
      ) : (
        <ul aria-label="Approved and delivered" className="divide-y divide-subtle">
          {deliverables.map((item) => {
            const version = versions.find((v) => v.id === item.currentVersion?.id);
            const isDelivered = item.status === "delivered";
            const canDownload = version?._perm.actions.includes("download");
            return (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                <div className="flex min-w-0 flex-1 flex-col">
                  {version ? (
                    <Link
                      href={watchHref(version.id)}
                      className="flex min-w-0 items-center text-body-lg text-fg-primary underline-offset-2 hover:underline pointer-coarse:min-h-11"
                    >
                      <span className="truncate">{item.name}</span>
                    </Link>
                  ) : (
                    <span className="truncate text-body-lg text-fg-primary">{item.name}</span>
                  )}
                  <span className="truncate text-body text-fg-secondary">
                    {[
                      projectName(item.projectId),
                      isDelivered ? (item.deliveredAt ? `Delivered ${day(item.deliveredAt)}` : "Delivered") : "Approved",
                    ].join(" · ")}
                  </span>
                </div>
                {version && canDownload ? (
                  <DownloadButton
                    perm={version._perm}
                    downloadUrl={() => api.getVideoDownloadUrl(version.id)}
                    label={`Download ${item.name}`}
                  />
                ) : (
                  <span className="shrink-0 text-body text-fg-secondary">
                    {isDelivered ? "Preparing delivery" : "Not delivered yet"}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
