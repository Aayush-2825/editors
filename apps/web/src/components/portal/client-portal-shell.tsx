"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilmIcon, LockIcon, LogOutIcon, ShieldCheckIcon } from "lucide-react";
import {
  Avatar,
  AvatarFallback,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  RoleBadge,
  StatusBadge,
  type StudioStatusKind,
  toast,
} from "@repo/ui";
import { authClient } from "@/lib/auth-client";

export interface ClientPortalShellProps {
  workspaceName: string;
  workspaceStatus?: StudioStatusKind;
  clientName?: string | null;
  user?: {
    name: string;
    email: string;
  } | null;
  children: React.ReactNode;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "CR";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

/**
 * Frame.io-inspired distraction-free cinema shell strictly isolated for `client_reviewer` accounts.
 * Contains zero links to internal studio navigation, team workloads, payouts, or billing.
 */
export function ClientPortalShell({
  workspaceName,
  workspaceStatus,
  clientName,
  user,
  children,
}: ClientPortalShellProps) {
  const router = useRouter();

  const handleSignOut = async () => {
    try {
      await authClient.signOut();
      toast.success("Signed out of Client Portal.");
      router.push("/sign-in");
      router.refresh();
    } catch {
      toast.error("Could not sign out.");
    }
  };

  return (
    <div className="flex min-h-dvh w-full max-w-full flex-col overflow-x-hidden bg-background text-foreground">
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border bg-background px-4 md:px-8">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/portal"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-studio-red text-studio-red-foreground"
            aria-label="Client portal home"
          >
            <FilmIcon className="size-4" />
          </Link>
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-semibold tracking-tight">
              {workspaceName}
            </span>
            {clientName ? (
              <Badge variant="outline" className="hidden sm:inline-flex truncate">
                {clientName}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <Badge variant="secondary" className="hidden md:inline-flex gap-1.5">
            <LockIcon />
            Client Review Theater
          </Badge>
          {workspaceStatus ? <StatusBadge status={workspaceStatus} /> : null}
          <RoleBadge role="client_reviewer" className="hidden sm:inline-flex" />

          {user ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Client account menu"
                  className="rounded-full"
                >
                  <Avatar className="size-7">
                    <AvatarFallback>{getInitials(user.name)}</AvatarFallback>
                  </Avatar>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
                  <span className="truncate text-sm font-medium text-foreground">
                    {user.name}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {user.email}
                  </span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    onClick={() => router.push("/settings/security")}
                  >
                    <ShieldCheckIcon />
                    <span>Security &amp; Privacy</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onClick={handleSignOut}>
                    <LogOutIcon />
                    <span>Sign out</span>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-6 md:px-8 md:py-7">
        {children}
      </main>
    </div>
  );
}
