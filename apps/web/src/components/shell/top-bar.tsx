"use client";

import * as React from "react";
import Link from "next/link";
import { SearchIcon } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { Button } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { ICON_STROKE } from "@/lib/icon-stroke";
import type {
  ShellCrumb,
  ShellMenuLink,
  ShellUser,
  ShellWorkspaceOption,
} from "./types";

/** Reads as a field and opens the search dialog. Below 768px it is the icon alone, so its name is in a tooltip there. */
export function SearchField({ onOpen }: { onOpen: () => void }) {
  return (
    <Tooltip content="Search" side="bottom" contentClassName="md:hidden">
      <Button
        flat
        aria-label="Search, Command K"
        onClick={onOpen}
        className="font-normal text-fg-secondary max-md:border-transparent max-md:px-2 md:min-w-56 md:justify-start"
      >
        <SearchIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4 shrink-0" />
        <span className="max-md:hidden">Search or Cmd+K</span>
      </Button>
    </Tooltip>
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
    <Menu>
      <MenuTrigger
        aria-label="Account menu"
        className="inline-flex size-11 shrink-0 items-center justify-center rounded-control"
      >
        <Avatar name={user.name} src={user.avatarUrl} />
      </MenuTrigger>
      <MenuContent align="end" className="w-64">
        <MenuLabel className="flex flex-col">
          <span className="truncate text-body-sm font-semibold text-fg-primary">{user.name}</span>
          <span className="truncate text-caption text-fg-muted">{user.email}</span>
        </MenuLabel>
        {workspaces.length > 1 ? (
          <>
            <MenuSeparator />
            <MenuLabel>Workspaces</MenuLabel>
            {workspaces.map((ws) => (
              <MenuItem key={ws.id} onSelect={() => void ws.onSelect()}>
                <span className="flex-1 truncate">{ws.name}</span>
                {ws.active ? <span className="text-caption text-fg-muted">Current</span> : null}
              </MenuItem>
            ))}
          </>
        ) : null}
        {links.length > 0 ? <MenuSeparator /> : null}
        {links.map((link) => (
          <MenuItem key={link.href} asChild>
            <Link href={link.href}>{link.label}</Link>
          </MenuItem>
        ))}
        {onSignOut ? (
          <>
            <MenuSeparator />
            <MenuItem onSelect={onSignOut}>Sign out</MenuItem>
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

export interface TopBarProps {
  brand: string;
  breadcrumbs: readonly ShellCrumb[];
  /** At the start of the bar: what opens the sidebar. With it, the breadcrumb shows at every width. */
  start?: React.ReactNode;
  onSearch?: () => void;
  /** Page-level controls that already existed (kept, not new). */
  actions?: React.ReactNode;
  menu?: AvatarMenuProps | null;
}

/**
 * 52px top bar with a hairline below. No back or forward arrows (the browser has them) and no bell
 * (the Inbox rail icon carries the unread badge). "Customize" is not here: it
 * belongs on Home, once Home customization exists.
 */
export function TopBar({ brand, breadcrumbs, start, onSearch, actions, menu }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 flex h-topbar shrink-0 items-center gap-3 border-b border-subtle bg-canvas px-gutter">
      {start ? (
        <>
          {start}
          <div className="min-w-0 flex-1">
            <Breadcrumbs items={breadcrumbs} />
          </div>
        </>
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate text-h3 text-fg-strong lg:hidden">{brand}</span>
          <div className="hidden min-w-0 flex-1 lg:block">
            <Breadcrumbs items={breadcrumbs} />
          </div>
        </>
      )}
      {onSearch ? <SearchField onOpen={onSearch} /> : null}
      {actions}
      {menu ? <AvatarMenu {...menu} /> : null}
    </header>
  );
}
