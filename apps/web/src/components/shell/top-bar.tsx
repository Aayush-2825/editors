"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronRightIcon, SearchIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { Avatar } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./menu";
import type {
  ShellCrumb,
  ShellMenuLink,
  ShellUser,
  ShellWorkspaceOption,
} from "./types";

export function Breadcrumbs({ items }: { items: readonly ShellCrumb[] }) {
  if (items.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1 text-body-sm text-fg-secondary">
        {items.map((crumb, index) => {
          const last = index === items.length - 1;
          return (
            <li key={`${crumb.label}-${index}`} className="flex min-w-0 items-center gap-1">
              {crumb.href && !last ? (
                <Link href={crumb.href} className="truncate hover:text-fg-primary">
                  {crumb.label}
                </Link>
              ) : (
                <span
                  aria-current={last ? "page" : undefined}
                  className={cn("truncate", last && "font-semibold text-fg-primary")}
                >
                  {crumb.label}
                </span>
              )}
              {!last ? (
                <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-fg-muted" />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function SearchPill({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Search, Command K"
      className="flex h-control min-h-9 items-center gap-2 rounded-full border border-control bg-raised px-3 text-body-sm text-fg-secondary hover:bg-selected md:min-w-56"
    >
      <SearchIcon aria-hidden="true" className="size-4 shrink-0" />
      <span className="hidden flex-1 text-left md:inline">Search or Cmd+K</span>
    </button>
  );
}

export interface AvatarMenuProps {
  user: ShellUser;
  workspaces?: readonly ShellWorkspaceOption[];
  links?: readonly ShellMenuLink[];
  onSignOut?: () => void;
}

export function AvatarMenu({ user, workspaces = [], links = [], onSignOut }: AvatarMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Account menu"
        className="inline-flex size-11 items-center justify-center rounded-full"
      >
        <Avatar name={user.name} src={user.avatarUrl} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="flex flex-col gap-0.5 normal-case">
          <span className="truncate text-body-sm font-semibold text-fg-primary">{user.name}</span>
          <span className="truncate text-caption text-fg-muted">{user.email}</span>
        </DropdownMenuLabel>
        {workspaces.length > 1 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
            {workspaces.map((ws) => (
              <DropdownMenuItem key={ws.id} onSelect={() => void ws.onSelect()}>
                <span className="flex-1 truncate">{ws.name}</span>
                {ws.active ? <span className="text-caption text-fg-muted">Current</span> : null}
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
        {links.length > 0 ? <DropdownMenuSeparator /> : null}
        {links.map((link) => (
          <DropdownMenuItem key={link.href} asChild>
            <Link href={link.href}>{link.label}</Link>
          </DropdownMenuItem>
        ))}
        {onSignOut ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onSignOut}>Sign out</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface TopBarProps {
  brand: string;
  breadcrumbs: readonly ShellCrumb[];
  onSearch?: () => void;
  /** Page-level controls that already existed (kept, not new). */
  actions?: React.ReactNode;
  menu?: AvatarMenuProps | null;
}

/**
 * 52px top bar. No back or forward arrows (the browser has them) and no bell
 * (the Inbox rail icon carries the unread badge). "Customize" is not here: it
 * belongs on Home, once Home customization exists.
 */
export function TopBar({ brand, breadcrumbs, onSearch, actions, menu }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 flex h-topbar shrink-0 items-center gap-3 bg-canvas px-gutter">
      <span className="text-h3 text-fg-strong lg:hidden">{brand}</span>
      <div className="hidden min-w-0 flex-1 lg:block">
        <Breadcrumbs items={breadcrumbs} />
      </div>
      <div className="flex-1 lg:hidden" />
      {onSearch ? <SearchPill onOpen={onSearch} /> : null}
      {actions}
      {menu ? <AvatarMenu {...menu} /> : null}
    </header>
  );
}
