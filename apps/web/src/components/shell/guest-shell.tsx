import * as React from "react";

import { TooltipProvider } from "@/components/ui/tooltip";
export interface GuestShellProps {
  workspaceName?: string;
  /** "Reviewing as <name>" once the guest has identified themselves. */
  reviewerName?: string | null;
  children: React.ReactNode;
}

/**
 * Guest Share shell: one deliverable, no navigation and no account chrome.
 * Just the studio name, who is reviewing, and the content.
 */
export function GuestShell({ workspaceName, reviewerName, children }: GuestShellProps) {
  return (
    <TooltipProvider>
    <div data-density="comfortable" className="flex min-h-dvh flex-col bg-canvas text-fg-primary">
      {workspaceName ? (
        <header className="flex h-topbar shrink-0 items-center justify-between gap-3 px-gutter">
          <span className="truncate text-h3 text-fg-strong">{workspaceName}</span>
          {reviewerName ? (
            <span className="truncate text-body-sm text-fg-secondary">Reviewing as {reviewerName}</span>
          ) : null}
        </header>
      ) : null}
      <main className="flex min-h-0 flex-1 flex-col px-gutter pb-6">{children}</main>
    </div>
    </TooltipProvider>
  );
}
