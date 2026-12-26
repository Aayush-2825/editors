"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { authClient } from "@/lib/auth-client";
import { OUTSIDE_READ_ONLY } from "@/lib/reason-copy";
import { OutsideCopy } from "@/lib/use-copy";
import { MAIN_ID, SkipLink } from "./skip-link";
import { AvatarMenu } from "./top-bar";

export interface ClientPortalShellProps {
  /** The studio's name; nothing until it is known. */
  workspaceName?: string;
  /** Workspace state from the API. Only `read_only` is said, and not why. */
  workspaceStatus?: string | null;
  clientName?: string | null;
  user?: { name: string; email: string } | null;
  children: React.ReactNode;
}

/**
 * Client Portal shell (DESIGN_SYSTEM 4.3): the studio's name and the client's account
 * in the top bar, no rail, content centred at 1120px, comfortable density. It links
 * nowhere into the studio.
 */
export function ClientPortalShell({ workspaceName, workspaceStatus, clientName, user, children }: ClientPortalShellProps) {
  const router = useRouter();
  const toast = useToast();

  const signOut = async () => {
    try {
      await authClient.signOut();
      toast.push({ message: "Signed out.", tone: "success" });
      router.push("/sign-in");
      router.refresh();
    } catch {
      toast.push({ message: "Could not sign out. Try again.", tone: "urgent" });
    }
  };

  return (
    <OutsideCopy>
      <TooltipProvider>
        <div data-density="comfortable" className="flex min-h-dvh flex-col bg-canvas text-fg-primary">
          <SkipLink />
          <header className="sticky top-0 z-30 h-topbar shrink-0 border-b border-subtle bg-canvas">
            <div className="mx-auto flex h-full w-full max-w-portal items-center justify-between gap-3 px-gutter">
              <Link
                href="/portal"
                aria-label="Client portal home"
                className="flex min-w-0 items-baseline gap-3 pointer-coarse:min-h-11 pointer-coarse:items-center"
              >
                <span className="truncate text-h3 text-fg-strong">{workspaceName}</span>
                {clientName ? <span className="truncate text-body text-fg-secondary max-sm:hidden">{clientName}</span> : null}
              </Link>
              {user ? (
                <AvatarMenu
                  user={user}
                  links={[{ label: "Security and privacy", href: "/settings/security" }]}
                  onSignOut={() => void signOut()}
                />
              ) : null}
            </div>
          </header>
          <main id={MAIN_ID} tabIndex={-1} className="mx-auto flex w-full max-w-portal flex-1 flex-col gap-6 px-gutter py-4 text-body-lg -outline-offset-2">
            {workspaceStatus === "read_only" ? (
              <p role="status" className="text-body text-fg-secondary">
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
