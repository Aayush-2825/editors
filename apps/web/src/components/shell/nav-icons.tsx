import {
  ClapperboardIcon,
  CreditCardIcon,
  FolderKanbanIcon,
  HomeIcon,
  InboxIcon,
  SettingsIcon,
  SquareCheckIcon,
  UsersIcon,
  WalletIcon,
  type LucideIcon,
} from "lucide-react";
import type { NavIconName } from "@/lib/nav-registry";

export const NAV_ICONS: Record<NavIconName, LucideIcon> = {
  home: HomeIcon,
  inbox: InboxIcon,
  projects: FolderKanbanIcon,
  tasks: SquareCheckIcon,
  review: ClapperboardIcon,
  payouts: WalletIcon,
  billing: CreditCardIcon,
  team: UsersIcon,
  settings: SettingsIcon,
};
