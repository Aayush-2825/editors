"use client";

import * as React from "react";
import {
  BellIcon,
  Building2Icon,
  ChevronDownIcon,
  FilmIcon,
  LogOutIcon,
  MenuIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  ShieldCheckIcon,
} from "lucide-react";
import type { WorkspaceRole } from "@repo/shared";
import { getClipColor, getInitials as getClipInitials } from "../lib/clip-color";
import { cn } from "../lib/utils";
import { Avatar, AvatarFallback, AvatarImage } from "./avatar";
import { Button } from "./button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { RoleBadge } from "./role-badge";
import { Separator } from "./separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "./sheet";
import { type StudioStatusKind } from "./status-badge";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./tooltip";

export interface StudioNavItem {
  id: string;
  label: string;
  shortLabel?: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  active?: boolean;
  badge?: string | number;
  section?: "primary" | "utility";
  onClick?: () => void;
}

export interface StudioBreadcrumb {
  label: string;
  href?: string;
}

export interface StudioUserInfo {
  name: string;
  email: string;
  avatarUrl?: string | null;
  role?: WorkspaceRole;
}

export interface StudioWorkspaceOption {
  id: string;
  name: string;
  slug: string;
  active?: boolean;
  onSelect: () => void;
}

export interface StudioNotificationItem {
  id: string;
  title: string;
  detail?: string;
  time?: string;
  /** Unread notifications are highlighted and counted in the header badge. */
  isRead?: boolean;
  /** Optional in-app destination opened when the notification is selected. */
  href?: string;
}

export interface StudioShellProps {
  workspaceName: string;
  workspaceMonogram?: string;
  workspaceStatus?: StudioStatusKind;
  pageTitle?: string;
  navItems: StudioNavItem[];
  breadcrumbs?: StudioBreadcrumb[];
  user?: StudioUserInfo | null;
  workspaceOptions?: StudioWorkspaceOption[];
  onSwitchControlPlane?: () => void;
  notifications?: StudioNotificationItem[];
  /** Called when a notification is selected; the app marks it as read. */
  onNotificationSelect?: (notification: StudioNotificationItem) => void;
  /** Called when the user clears the notification centre. */
  onMarkAllNotificationsRead?: () => void;
  /** Link to the full notification settings page. */
  onNavigateNotificationSettings?: () => void;
  headerActions?: React.ReactNode;
  secondarySidebar?: React.ReactNode;
  inspector?: React.ReactNode;
  banner?: React.ReactNode;
  quickAction?: {
    label: string;
    href?: string;
    onClick?: () => void;
    icon?: React.ComponentType<{ className?: string }>;
  };
  defaultRailExpanded?: boolean;
  renderLink?: (props: {
    href: string;
    className?: string;
    children: React.ReactNode;
    onClick?: () => void;
    "aria-label"?: string;
    "aria-current"?: "page" | undefined;
  }) => React.ReactNode;
  onSignOut?: () => void;
  onNavigateSecurity?: () => void;
  children: React.ReactNode;
}

function BrandGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="2.5"
        y="4"
        width="15"
        height="12"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M7 4v12M13 4v12"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <circle cx="10" cy="10" r="1.5" fill="currentColor" />
    </svg>
  );
}

export function StudioShell({
  workspaceName,
  workspaceMonogram,
  pageTitle,
  navItems,
  breadcrumbs = [],
  user,
  workspaceOptions = [],
  onSwitchControlPlane,
  notifications = [],
  headerActions,
  secondarySidebar,
  inspector,
  banner,
  defaultRailExpanded = false,
  renderLink,
  onSignOut,
  onNavigateSecurity,
  onNotificationSelect,
  onMarkAllNotificationsRead,
  onNavigateNotificationSettings,
  children,
}: StudioShellProps) {
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [railExpanded, setRailExpanded] = React.useState(defaultRailExpanded);
  const userClip = user ? getClipColor(user.email || user.name) : null;
  const unreadCount = notifications.filter((note) => note.isRead === false).length;

  const primaryItems = navItems.filter((item) => item.section !== "utility");
  const utilityItems = navItems.filter((item) => item.section === "utility");
  const mobileDockItems = navItems.slice(0, 3);
  const resolvedPageTitle =
    pageTitle ??
    breadcrumbs[breadcrumbs.length - 1]?.label ??
    navItems.find((item) => item.active)?.label ??
    "";

  const LinkRenderer = ({
    href,
    className,
    children: linkChildren,
    onClick,
    "aria-label": ariaLabel,
    "aria-current": ariaCurrent,
  }: {
    href: string;
    className?: string;
    children: React.ReactNode;
    onClick?: () => void;
    "aria-label"?: string;
    "aria-current"?: "page" | undefined;
  }) => {
    if (renderLink) {
      return (
        <>
          {renderLink({
            href,
            className,
            children: linkChildren,
            onClick,
            "aria-label": ariaLabel,
            "aria-current": ariaCurrent,
          })}
        </>
      );
    }
    return (
      <a
        href={href}
        className={className}
        onClick={onClick}
        aria-label={ariaLabel}
        aria-current={ariaCurrent}
      >
        {linkChildren}
      </a>
    );
  };

  const renderBrandMark = () => (
    <LinkRenderer
      href="/"
      aria-label={`${workspaceName} home`}
      className="flex size-7 shrink-0 items-center justify-center rounded-md bg-studio-red text-studio-red-foreground shadow-[inset_0_1px_0_0_rgba(255,255,255,0.2)] transition-opacity duration-150 hover:opacity-90"
    >
      {workspaceMonogram ? (
        <span className="font-mono text-xs font-semibold">{workspaceMonogram}</span>
      ) : (
        <BrandGlyph className="size-4" />
      )}
    </LinkRenderer>
  );

  const renderRailNavItem = (item: StudioNavItem) => {
    const Icon = item.icon;

    const itemNode = (
      <div className="relative flex w-full items-center">
        {item.active ? (
          <span
            aria-hidden="true"
            className="absolute top-2 bottom-2 -left-1.5 w-0.5 rounded-r-full bg-studio-red"
          />
        ) : null}
        <LinkRenderer
          href={item.href}
          onClick={item.onClick}
          aria-label={item.label}
          aria-current={item.active ? "page" : undefined}
          className={cn(
            "relative flex h-10 w-full items-center rounded-md transition-[background-color,color] duration-150 ease-[var(--ease-studio-out)]",
            railExpanded ? "justify-between px-3 text-[13px] font-medium" : "justify-center px-0",
            item.active
              ? "bg-secondary/80 text-foreground"
              : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground",
          )}
        >
          <span
            className={cn(
              "flex min-w-0 items-center",
              railExpanded ? "gap-3" : "justify-center",
            )}
          >
            <Icon
              className={cn(
                "size-5 shrink-0 stroke-[1.5]",
                item.active ? "fill-current/20" : "",
              )}
            />
            {railExpanded ? <span className="truncate">{item.label}</span> : null}
          </span>
          {item.badge !== undefined && railExpanded ? (
            <span className="studio-tabular font-mono text-caption text-muted-foreground">
              {item.badge}
            </span>
          ) : null}
        </LinkRenderer>
      </div>
    );

    if (railExpanded) {
      return <React.Fragment key={item.id}>{itemNode}</React.Fragment>;
    }

    return (
      <Tooltip key={item.id}>
        <TooltipTrigger asChild>{itemNode}</TooltipTrigger>
        <TooltipContent side="right">{item.label}</TooltipContent>
      </Tooltip>
    );
  };

  return (
    <TooltipProvider>
      <div
        data-slot="studio-shell"
        className="relative flex h-dvh w-full max-w-full flex-col overflow-hidden bg-background text-foreground"
      >
        {/* 48px Studio Top Bar (fixed in viewport) */}
        <header className="z-30 flex h-12 w-full shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-3 md:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
            <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
              <SheetTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="md:hidden min-h-10 min-w-10"
                  aria-label="Open navigation"
                >
                  <MenuIcon />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="p-0">
                <SheetHeader className="border-b border-border px-4 py-4">
                  <div className="flex items-center gap-3 pr-6">
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-studio-red text-studio-red-foreground">
                      <FilmIcon className="size-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <SheetTitle className="truncate text-sm">
                        {workspaceName}
                      </SheetTitle>
                      <SheetDescription className="truncate text-xs">
                        Codec Studio
                      </SheetDescription>
                    </div>
                  </div>
                </SheetHeader>

                <nav
                  aria-label="Mobile studio navigation"
                  className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-3"
                >
                  {navItems.map((item) => {
                    const Icon = item.icon;
                    return (
                      <LinkRenderer
                        key={item.id}
                        href={item.href}
                        onClick={() => {
                          item.onClick?.();
                          setMobileOpen(false);
                        }}
                        aria-current={item.active ? "page" : undefined}
                        className={cn(
                          "flex min-h-11 items-center justify-between rounded-md border px-3 py-2 text-sm font-medium transition-colors",
                          item.active
                            ? "border-border bg-secondary text-foreground"
                            : "border-transparent text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
                        )}
                      >
                        <span className="flex items-center gap-3">
                          <Icon className="size-4 shrink-0" />
                          <span>{item.label}</span>
                        </span>
                        {item.badge !== undefined ? (
                          <span className="studio-tabular rounded-sm bg-card px-2 py-0.5 text-xs text-foreground">
                            {item.badge}
                          </span>
                        ) : null}
                      </LinkRenderer>
                    );
                  })}

                  {workspaceOptions.length > 0 || onSwitchControlPlane ? (
                    <div className="mt-3 border-t border-border pt-3">
                      <p className="px-3 pb-1.5 text-xs font-medium text-muted-foreground">
                        Switch studio
                      </p>
                      <div className="flex flex-col gap-1">
                        {workspaceOptions.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setMobileOpen(false);
                              opt.onSelect();
                            }}
                            className="flex min-h-11 items-center justify-between rounded-md px-3 py-2 text-left text-sm text-foreground hover:bg-secondary"
                          >
                            <span className="truncate">{opt.name}</span>
                          </button>
                        ))}
                        {onSwitchControlPlane ? (
                          <button
                            type="button"
                            onClick={() => {
                              setMobileOpen(false);
                              onSwitchControlPlane();
                            }}
                            className="flex min-h-11 items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-muted-foreground hover:bg-secondary hover:text-foreground"
                          >
                            <Building2Icon className="size-4" />
                            <span>All studios</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </nav>

                {user ? (
                  <div className="mt-auto border-t border-border p-4">
                    <div className="flex items-center gap-3">
                      <Avatar className="size-9 rounded-md">
                        {user.avatarUrl ? (
                          <AvatarImage src={user.avatarUrl} alt={user.name} />
                        ) : null}
                        <AvatarFallback
                          style={
                            userClip
                              ? {
                                  backgroundColor: userClip.softBg,
                                  color: userClip.textHex,
                                  border: `1px solid ${userClip.borderHex}`,
                                }
                              : undefined
                          }
                          className="rounded-md text-label font-medium"
                        >
                          {getClipInitials(user.name)}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">
                          {user.name}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {user.email}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      {user.role ? <RoleBadge role={user.role} /> : null}
                      {onSignOut ? (
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => {
                            setMobileOpen(false);
                            onSignOut();
                          }}
                        >
                          <LogOutIcon data-icon="inline-start" />
                          Sign out
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </SheetContent>
            </Sheet>

            {renderBrandMark()}

            {/* Studio Switcher */}
            {workspaceOptions.length > 0 || onSwitchControlPlane ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 min-w-0 max-w-full shrink sm:max-w-56 justify-between gap-1.5 border-border bg-card px-2.5 text-[13px]"
                    aria-label="Switch studio"
                  >
                    <span className="min-w-0 truncate font-medium">
                      {workspaceName}
                    </span>
                    <ChevronDownIcon className="shrink-0 opacity-60" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-60">
                  <DropdownMenuLabel>Studios</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    {workspaceOptions.map((opt) => (
                      <DropdownMenuItem key={opt.id} onClick={opt.onSelect}>
                        <span className="truncate font-medium">{opt.name}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                  {onSwitchControlPlane ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuItem onClick={onSwitchControlPlane}>
                          <Building2Icon />
                          <span>All studios</span>
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                    </>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <span className="min-w-0 truncate text-sm font-medium tracking-tight">
                {workspaceName}
              </span>
            )}

            {resolvedPageTitle ? (
              <div className="hidden md:flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
                <span aria-hidden="true" className="text-border">
                  /
                </span>
                <span className="truncate text-foreground">
                  {resolvedPageTitle}
                </span>
              </div>
            ) : null}
          </div>

          {/* Right: Header actions, Notifications, Avatar */}
          <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
            {headerActions}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={
                    unreadCount > 0
                      ? `Notifications (${unreadCount} unread)`
                      : "Notifications"
                  }
                  className="relative"
                >
                  <BellIcon />
                  {unreadCount > 0 ? (
                    <span
                      aria-hidden="true"
                      className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-studio-red"
                    />
                  ) : null}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-80">
                <div className="flex items-center justify-between gap-2 px-2 py-1.5">
                  <DropdownMenuLabel className="p-0">
                    Notifications
                    {unreadCount > 0 ? (
                      <span className="ml-2 text-[11px] font-normal text-muted-foreground">
                        {unreadCount} unread
                      </span>
                    ) : null}
                  </DropdownMenuLabel>
                  <div className="flex items-center gap-1">
                    {unreadCount > 0 && onMarkAllNotificationsRead ? (
                      <button
                        type="button"
                        className="rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                        onClick={onMarkAllNotificationsRead}
                      >
                        Mark all read
                      </button>
                    ) : null}
                    {onNavigateNotificationSettings ? (
                      <button
                        type="button"
                        className="rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                        onClick={onNavigateNotificationSettings}
                      >
                        Settings
                      </button>
                    ) : null}
                  </div>
                </div>
                <DropdownMenuSeparator />
                {notifications.length === 0 ? (
                  <div className="px-3 py-5 text-center text-xs text-muted-foreground">
                    No notifications right now.
                  </div>
                ) : (
                  <DropdownMenuGroup className="max-h-80 overflow-y-auto">
                    {notifications.map((note) => (
                      <DropdownMenuItem
                        key={note.id}
                        className="flex flex-col items-start gap-0.5 py-2"
                        onSelect={() => onNotificationSelect?.(note)}
                      >
                        <span
                          className={
                            note.isRead === false
                              ? "text-xs font-semibold text-foreground"
                              : "text-xs font-medium text-foreground"
                          }
                        >
                          {note.title}
                        </span>
                        {note.detail ? (
                          <span className="text-xs text-muted-foreground">
                            {note.detail}
                          </span>
                        ) : null}
                        {note.time ? (
                          <span className="text-[11px] text-muted-foreground/80">
                            {note.time}
                          </span>
                        ) : null}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            {user ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Account menu"
                    className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                  >
                    <Avatar className="size-7 rounded-md">
                      {user.avatarUrl ? (
                        <AvatarImage src={user.avatarUrl} alt={user.name} />
                      ) : null}
                      <AvatarFallback
                        style={
                          userClip
                            ? {
                                backgroundColor: userClip.softBg,
                                color: userClip.textHex,
                                border: `1px solid ${userClip.borderHex}`,
                              }
                            : undefined
                        }
                        className="rounded-md text-caption font-medium"
                      >
                        {getClipInitials(user.name)}
                      </AvatarFallback>
                    </Avatar>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <DropdownMenuLabel className="flex flex-col gap-1 font-normal">
                    <span className="truncate text-sm font-medium text-foreground">
                      {user.name}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {user.email}
                    </span>
                    {user.role ? (
                      <div className="pt-1">
                        <RoleBadge role={user.role} />
                      </div>
                    ) : null}
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    {onNavigateSecurity ? (
                      <DropdownMenuItem onClick={onNavigateSecurity}>
                        <ShieldCheckIcon />
                        <span>Security &amp; privacy</span>
                      </DropdownMenuItem>
                    ) : null}
                    {onSignOut ? (
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={onSignOut}
                      >
                        <LogOutIcon />
                        <span>Sign out</span>
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        </header>

        {/* Body: Fixed 56px->220px Left Rail + Scrollable Content Only */}
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <aside
            aria-label="Studio navigation"
            className={cn(
              "hidden md:flex md:h-full md:shrink-0 md:flex-col md:justify-between md:overflow-hidden md:border-r md:border-sidebar-border md:bg-sidebar md:py-3 transition-[width] duration-150 ease-[var(--ease-studio-out)]",
              railExpanded ? "md:w-[220px]" : "md:w-14",
            )}
          >
            <nav
              aria-label="Primary studio navigation"
              className="flex flex-col gap-1 px-1.5"
            >
              {primaryItems.map(renderRailNavItem)}
            </nav>

            <div className="flex flex-col gap-1.5 px-1.5">
              {utilityItems.length > 0 ? (
                <>
                  <Separator className="my-1 bg-sidebar-border" />
                  <div className="flex flex-col gap-1">
                    {utilityItems.map(renderRailNavItem)}
                  </div>
                </>
              ) : null}

              <Separator className="my-1 bg-sidebar-border" />
              <Button
                variant="ghost"
                size={railExpanded ? "sm" : "icon-sm"}
                className={cn(
                  "text-muted-foreground hover:text-foreground",
                  railExpanded ? "w-full justify-start px-3" : "mx-auto",
                )}
                aria-label={railExpanded ? "Collapse sidebar" : "Expand sidebar"}
                aria-expanded={railExpanded}
                onClick={() => setRailExpanded((prev) => !prev)}
              >
                {railExpanded ? (
                  <PanelLeftCloseIcon className="size-4 stroke-[1.5]" />
                ) : (
                  <PanelLeftOpenIcon className="size-4 stroke-[1.5]" />
                )}
                {railExpanded ? <span className="text-xs">Collapse</span> : null}
              </Button>
            </div>
          </aside>

          {secondarySidebar ? (
            <aside className="hidden lg:block lg:h-full lg:w-64 lg:shrink-0 lg:overflow-y-auto lg:border-r lg:border-border lg:bg-card">
              {secondarySidebar}
            </aside>
          ) : null}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {banner ? (
              <div className="border-b border-border bg-card px-4 py-2.5 md:px-6">
                {banner}
              </div>
            ) : null}

            <main className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-6 pb-28 md:px-10 md:py-10 md:pb-10">
              {inspector ? (
                <div className="mx-auto grid w-full max-w-[1200px] grid-cols-1 gap-6 lg:grid-cols-12">
                  <div className="min-w-0 lg:col-span-8">{children}</div>
                  <aside className="min-w-0 lg:sticky lg:top-0 lg:col-span-4 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto lg:border-l lg:border-border lg:pl-6">
                    {inspector}
                  </aside>
                </div>
              ) : (
                <div className="mx-auto w-full max-w-[1200px] min-w-0">
                  {children}
                </div>
              )}
            </main>
          </div>
        </div>

        {/* Mobile Bottom Navigation (never truncates, >=12px, safe-area padded) */}
        {mobileDockItems.length > 0 ? (
          <nav
            aria-label="Mobile navigation"
            className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-border bg-background px-1 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:hidden"
          >
            {mobileDockItems.map((item) => {
              const Icon = item.icon;
              const compactLabel =
                item.shortLabel ?? item.label.split(" ")[0] ?? item.label;
              return (
                <LinkRenderer
                  key={item.id}
                  href={item.href}
                  onClick={item.onClick}
                  aria-current={item.active ? "page" : undefined}
                  className={cn(
                    "relative flex min-h-11 flex-col items-center justify-center gap-1 rounded-md px-1 py-1 text-xs font-medium whitespace-nowrap transition-colors",
                    item.active
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {item.active ? (
                    <span
                      aria-hidden="true"
                      className="absolute top-0 h-0.5 w-6 rounded-full bg-studio-red"
                    />
                  ) : null}
                  <Icon className="size-4 shrink-0" />
                  <span>{compactLabel}</span>
                </LinkRenderer>
              );
            })}
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="flex min-h-11 cursor-pointer flex-col items-center justify-center gap-1 rounded-md px-1 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground hover:text-foreground"
            >
              <MenuIcon className="size-4 shrink-0" />
              <span>More</span>
            </button>
          </nav>
        ) : null}
      </div>
    </TooltipProvider>
  );
}
