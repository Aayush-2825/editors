import type * as React from "react";
import { StatusLabel } from "@/components/ui/status-label";
import type { StatusName } from "@/components/ui/status";
import { VersionStack, type VersionStackProps } from "@/components/ui/version-stack";

export interface ReviewBarProps {
  versions: VersionStackProps["versions"];
  currentId: string;
  onSelectVersion: (versionId: string) => void;
  status: { label: string; tone: StatusName } | null;
  /** What this person may do with the review, the primary action last. */
  children?: React.ReactNode;
}

/** The row under the player: which version and where it stands, then what may be decided (DESIGN_SYSTEM 6.4). */
export function ReviewBar({ versions, currentId, onSelectVersion, status, children }: ReviewBarProps) {
  return (
    <div role="group" aria-label="Review" className="flex min-h-(--review-action-h) flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
      <div className="flex max-w-full min-w-0 flex-wrap items-center gap-x-3">
        <VersionStack versions={versions} currentId={currentId} onSelect={onSelectVersion} />
        {status ? <StatusLabel status={status.tone} label={status.label} className="shrink-0" /> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 empty:hidden max-sm:w-full max-sm:[&>button]:flex-1">{children}</div>
    </div>
  );
}
