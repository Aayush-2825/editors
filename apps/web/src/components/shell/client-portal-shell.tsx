"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilmIcon } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { StatusBadge } from "@/components/ui/status-badge";
import { useToast } from "@/components/ui/toast";
import { AvatarMenu } from "./top-bar";
import type { StatusName } from "@/components/ui/status";

import { TooltipProvider } from "@/components/ui/tooltip";
export interface ClientPortalShellProps {
  workspaceName: string;
  /** Workspace state from the API; plain `active` shows nothing. */
  workspaceStatus?: string | null;
  clientName?: string | null;
  user?: { name: string; email: string } | null;
  children: React.ReactNode;
}

const WORKSPACE_BADGE: Record<string, { status: StatusName; label: string }> = {
  past_due: { status: "attention", label: "Payment past due" },
  read_only: { status: "attention", label: "Read-only" },
  suspended: { status: "urgent", label: "Suspended" },
};

/**
 * Client Portal shell (DESIGN_SYSTEM 4.3): studio brand and the client's user
 * chip in the top bar, no rail, content centred at 1120px, comfortable density.
 * It links nowhere into internal navigation.
 */
export function ClientPortalShell({
  workspaceName,
  workspaceStatus,
  clientName,
  user,
  children,
}: ClientPortalShellProps) {
  const router = useRouter();
  const toast = useToast();
  const workspaceBadge = workspaceStatus ? WORKSPACE_BADGE[workspaceStatus] : undefined;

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
    <TooltipProvider>
    <div data-density="comfortable" className="flex min-h-dvh flex-col bg-canvas text-fg-primary">
      <header className="sticky top-0 z-30 flex h-topbar shrink-0 items-center bg-canvas">
        <div className="mx-auto flex w-full max-w-portal items-center justify-between gap-3 px-gutter">
          <Link href="/portal" className="flex min-w-0 items-center gap-3" aria-label="Client portal home">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-bg text-accent-fg">
              <FilmIcon aria-hidden="true" className="size-4" />
            </span>
            <span className="truncate text-h3 text-fg-strong">{workspaceName}</span>
            {clientName ? (
              <span className="hidden truncate rounded-full border border-control px-2.5 py-0.5 text-caption text-fg-secondary sm:inline">
                {clientName}
              </span>
            ) : null}
          </Link>
          <div className="flex shrink-0 items-center gap-2">
            <span className="hidden rounded-full bg-selected px-2.5 py-0.5 text-caption text-fg-secondary sm:inline">
              Client Reviewer
            </span>
            {workspaceBadge ? (
              <StatusBadge status={workspaceBadge.status} label={workspaceBadge.label} />
            ) : null}
            {user ? (
              <AvatarMenu
                user={user}
                links={[{ label: "Security and privacy", href: "/settings/security" }]}
                onSignOut={() => void signOut()}
              />
            ) : null}
          </div>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-portal flex-1 flex-col gap-6 px-gutter py-6 text-body-lg">
        {children}
      </main>
    </div>
    </TooltipProvider>
  );
}
