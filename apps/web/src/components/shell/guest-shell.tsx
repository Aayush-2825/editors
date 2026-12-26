import type * as React from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OUTSIDE_READ_ONLY } from "@/lib/reason-copy";
import { OutsideCopy } from "@/lib/use-copy";
import { MAIN_ID, SkipLink } from "./skip-link";

export interface GuestShellProps {
  workspaceName?: string;
  /** "Reviewing as <name>" once the guest has said who they are. */
  reviewerName?: string | null;
  /** The studio takes no changes. Said without why. */
  readOnly?: boolean;
  children: React.ReactNode;
}

/** Guest Share shell: no navigation and no account, just the studio's name, who is reviewing, and the content. */
export function GuestShell({ workspaceName, reviewerName, readOnly, children }: GuestShellProps) {
  return (
    <OutsideCopy>
      <TooltipProvider>
        <div data-density="comfortable" className="flex min-h-dvh flex-col bg-canvas text-fg-primary">
          <SkipLink />
          <header className="h-topbar shrink-0 border-b border-subtle">
            <div className="mx-auto flex h-full w-full max-w-portal items-center justify-between gap-3 px-gutter">
              <span className="truncate text-h3 text-fg-strong">{workspaceName}</span>
              {reviewerName ? <span className="truncate text-body text-fg-secondary">Reviewing as {reviewerName}</span> : null}
            </div>
          </header>
          <main id={MAIN_ID} tabIndex={-1} className="mx-auto flex min-h-0 w-full max-w-portal flex-1 flex-col px-gutter py-4 text-body-lg -outline-offset-2">
            {readOnly ? (
              <p role="status" className="pb-4 text-body text-fg-secondary">
                {OUTSIDE_READ_ONLY}
              </p>
            ) : null}
            {children}
          </main>
        </div>
      </TooltipProvider>
    </OutsideCopy>
  );
}
