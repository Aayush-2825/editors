import type { NavIconName } from "@/lib/nav-registry";

/** A rail or tab-bar item after the registry has been filtered and activated. */
export interface ShellNavItem {
  id: string;
  label: string;
  shortLabel: string;
  href: string;
  icon: NavIconName;
  active: boolean;
  section: "primary" | "utility";
  shortcut?: string;
  /** Unread count; shown capped at 99+. */
  badge?: number;
  tab?: boolean;
}

export interface ShellCrumb {
  label: string;
  href?: string;
}

export interface ShellUser {
  name: string;
  email: string;
  avatarUrl?: string | null;
  /** Accepted so callers can pass their user object whole; the shell does not read it. */
  role?: string;
}

export interface ShellWorkspaceOption {
  id: string;
  name: string;
  active: boolean;
  onSelect: () => void | Promise<void>;
}

export interface ShellMenuLink {
  label: string;
  href: string;
}

export function formatBadge(count: number): string {
  return count > 99 ? "99+" : String(count);
}
