import {
  ClapperboardIcon,
  CreditCardIcon,
  FileTextIcon,
  FolderKanbanIcon,
  HomeIcon,
  InboxIcon,
  MessageSquareIcon,
  SettingsIcon,
  SquareCheckIcon,
  UsersIcon,
  WalletIcon,
  type LucideIcon,
} from "lucide-react";
import { ICON_STROKE } from "@/lib/icon-stroke";
import type { NavIconName } from "@/lib/nav-registry";
import { formatBadge, type ShellNavItem } from "./types";

export const NAV_ICONS: Record<NavIconName, LucideIcon> = {
  home: HomeIcon,
  inbox: InboxIcon,
  projects: FolderKanbanIcon,
  tasks: SquareCheckIcon,
  review: ClapperboardIcon,
  scripts: FileTextIcon,
  chat: MessageSquareIcon,
  payouts: WalletIcon,
  billing: CreditCardIcon,
  team: UsersIcon,
  settings: SettingsIcon,
};

/** The unread count as it is shown, or nothing. */
export const badgeOf = (item: ShellNavItem) => (item.badge && item.badge > 0 ? formatBadge(item.badge) : null);

/** What the link is called: the icon and the count on it are decoration. */
export function navLabel(item: ShellNavItem): string {
  const badge = badgeOf(item);
  return badge ? `${item.label}, ${badge} unread` : item.label;
}

/** An entry's 18px icon with its count, the same in the rail and in the tab bar. */
export function NavIcon({ item }: { item: ShellNavItem }) {
  const Icon = NAV_ICONS[item.icon];
  const badge = badgeOf(item);
  return (
    <span aria-hidden="true" className="relative shrink-0">
      <Icon strokeWidth={ICON_STROKE} className="size-4.5" />
      {badge ? (
        // Held at its right, so that 99+ stays inside the 48px of the rail.
        <span className="absolute -top-2 -right-3 flex h-4 min-w-4 items-center justify-center rounded-control bg-status-urgent px-0.5 text-caption text-status-urgent-on">
          {badge}
        </span>
      ) : null}
    </span>
  );
}
