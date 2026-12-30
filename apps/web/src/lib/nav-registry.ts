import type { TenantRole } from "@repo/shared";

/**
 * The single source for the app shell's primary navigation
 * (DESIGN_SYSTEM.md 4.1). The rail and the bottom tab bar both read it, filtered
 * by role, server-allowed actions and feature flag. An entry exists only when its
 * page works for the roles listed; there are no "Coming soon" items.
 */

/** Feature flags. An entry whose flag is off is never rendered. */
export const NAV_FLAGS = {
  always: true,
  /** The rail badge is what is unread in it. */
  inbox: true,
} as const;

export type NavFlag = keyof typeof NAV_FLAGS;
export type NavFlags = Record<NavFlag, boolean>;

export type NavIconName =
  | "home"
  | "inbox"
  | "projects"
  | "tasks"
  | "review"
  | "scripts"
  | "chat"
  | "payouts"
  | "billing"
  | "team"
  | "settings";

export interface NavEntry {
  id: string;
  label: string;
  /** Shown under the icon in the bottom tab bar. */
  shortLabel: string;
  href: string;
  icon: NavIconName;
  /** Tenant roles that may see the entry. Platform admins act as their member role only. */
  roles: readonly TenantRole[];
  flag: NavFlag;
  /**
   * Server action that must be in `_perm.actions` as well. The role list is a
   * floor for hiding obviously irrelevant items; the server decides.
   */
  action?: string;
  /** Keyboard shortcut shown in the tooltip. */
  shortcut?: string;
  /** Matches `pathname` starting with `href` unless `exact`. */
  exact?: boolean;
  /** Rail group: `primary` above the spacer, `utility` below it. */
  section: "primary" | "utility";
  /** Bottom tab bar (below 1024px) shows these; the rest go under More. */
  tab?: boolean;
  badge?: "inbox";
}

const STAFF: readonly TenantRole[] = [
  "agency_owner",
  "project_manager",
  "editor",
  "scriptwriter",
];

export const NAV_REGISTRY: readonly NavEntry[] = [
  {
    id: "home",
    label: "Home",
    shortLabel: "Home",
    href: "/",
    icon: "home",
    roles: STAFF,
    flag: "always",
    shortcut: "G H",
    exact: true,
    section: "primary",
    tab: true,
  },
  {
    id: "inbox",
    label: "Inbox",
    shortLabel: "Inbox",
    href: "/inbox",
    icon: "inbox",
    roles: STAFF,
    flag: "inbox",
    shortcut: "G I",
    section: "primary",
    tab: true,
    badge: "inbox",
  },
  {
    id: "projects",
    label: "Projects",
    shortLabel: "Projects",
    href: "/projects",
    icon: "projects",
    roles: STAFF,
    flag: "always",
    shortcut: "G P",
    section: "primary",
    tab: true,
  },
  {
    id: "tasks",
    label: "Tasks",
    shortLabel: "Tasks",
    href: "/tasks",
    icon: "tasks",
    roles: STAFF,
    flag: "always",
    shortcut: "G T",
    section: "primary",
  },
  {
    id: "review",
    label: "Review queue",
    shortLabel: "Review",
    href: "/review",
    icon: "review",
    roles: STAFF,
    flag: "always",
    shortcut: "G R",
    section: "primary",
    tab: true,
  },
  {
    id: "scripts",
    label: "Scripts",
    shortLabel: "Scripts",
    href: "/scripts",
    icon: "scripts",
    roles: STAFF,
    flag: "always",
    section: "primary",
  },
  {
    id: "chat",
    label: "Chat",
    shortLabel: "Chat",
    href: "/chat",
    icon: "chat",
    roles: STAFF,
    flag: "always",
    section: "primary",
  },
  {
    id: "payouts",
    label: "Payouts",
    shortLabel: "Payouts",
    href: "/payouts",
    icon: "payouts",
    roles: ["agency_owner", "editor"],
    flag: "always",
    action: "view_payouts",
    section: "primary",
  },
  {
    id: "billing",
    label: "Billing",
    shortLabel: "Billing",
    href: "/settings/billing",
    icon: "billing",
    roles: ["agency_owner"],
    flag: "always",
    action: "view_billing",
    section: "utility",
  },
  {
    id: "team",
    label: "Team",
    shortLabel: "Team",
    href: "/team",
    icon: "team",
    roles: ["agency_owner", "project_manager"],
    flag: "always",
    action: "view_team",
    section: "utility",
  },
  {
    id: "settings",
    label: "Settings",
    shortLabel: "Settings",
    href: "/settings/security",
    icon: "settings",
    roles: STAFF,
    flag: "always",
    section: "utility",
  },
];

export type NavViewerRole = TenantRole | "platform_admin";

export interface NavFilterContext {
  /** `_perm.actions` from the server; `null` skips the action check (tests, loading). */
  actions: readonly string[] | null;
  flags: NavFlags;
}

export function visibleNavEntries(
  role: NavViewerRole | null,
  ctx: NavFilterContext,
): NavEntry[] {
  if (!role || role === "platform_admin") return [];
  return NAV_REGISTRY.filter((entry) => {
    if (!ctx.flags[entry.flag]) return false;
    if (!entry.roles.includes(role)) return false;
    if (entry.action && ctx.actions && !ctx.actions.includes(entry.action)) {
      return false;
    }
    return true;
  });
}

export function isNavActive(entry: NavEntry, pathname: string): boolean {
  if (entry.exact) return pathname === entry.href;
  // Billing is a pane of Settings with its own entry: only that one lights up there.
  if (entry.id === "settings" && pathname.startsWith("/settings/billing")) return false;
  const base = entry.id === "settings" ? "/settings" : entry.href;
  return pathname === base || pathname.startsWith(`${base}/`);
}

/** The rail's "+ New" menu. Each entry opens something that already exists. */
export interface NewMenuEntry {
  id: string;
  label: string;
  href: string;
  /** Server action required in `_perm.actions`. */
  action: string;
}

export const NEW_MENU: readonly NewMenuEntry[] = [
  {
    id: "project",
    label: "New project",
    href: "/projects?new=1",
    action: "manage_projects",
  },
];

export function visibleNewEntries(actions: readonly string[]): NewMenuEntry[] {
  return NEW_MENU.filter((entry) => actions.includes(entry.action));
}
