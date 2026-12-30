"use client";

/** Settings (B7-PLAN §7.2): the list at the left, the chosen pane beside it. Below 768px the list is its own screen. */
import * as React from "react";
import Link from "next/link";
import { ChevronLeftIcon } from "lucide-react";
import { useWorkspaceSession } from "@/components/providers";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { offers } from "@/lib/perm";
import { CodecIcon, type CodecIconName } from "@/components/icons/codec-icons";

export type SettingsPane = "security" | "notifications" | "billing" | "audit" | "deleted";

/** `needs`: the workspace action that shows the entry, also while a read-only lock holds it. Without one it is there for whoever `inStudio` says. */
const PANES: readonly { id: SettingsPane; label: string; icon: CodecIconName; inStudio?: boolean; needs?: string }[] = [
  { id: "security", label: "Security", icon: "security" },
  { id: "notifications", label: "Notifications", icon: "notifications", inStudio: true },
  { id: "billing", label: "Billing and storage", icon: "storage", needs: "view_billing" },
  { id: "audit", label: "Audit log", icon: "audit", needs: "view_team" },
  { id: "deleted", label: "Recently deleted", icon: "deleted", needs: "manage_projects" },
];

export function SettingsPanes({ current, children }: { current: SettingsPane | null; children?: React.ReactNode }) {
  const workspace = useWorkspaceSession()?.currentWorkspace;
  const shown = PANES.filter(({ inStudio, needs }) => (!inStudio || workspace) && (!needs || offers(workspace?._perm, needs)));
  return (
    <div className="flex w-full flex-col gap-4 pt-4 md:flex-row md:gap-8">
      {current === null ? null : (
        <Link href="/settings" className="flex min-h-11 items-center gap-1 text-body-sm font-semibold text-fg-secondary md:hidden">
          <ChevronLeftIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4" />
          Settings
        </Link>
      )}
      <nav aria-label="Settings" className={cn("shrink-0 md:block md:w-48", current !== null && "hidden")}>
        <ul className="flex flex-col">
          {shown.map(({ id, label, icon }) => (
            <li key={id}>
              <Link
                href={`/settings/${id}`}
                aria-current={id === current ? "page" : undefined}
                className={cn(
                  "group/ic flex min-h-control-flat items-center gap-2 border-l-2 px-3 text-body-sm font-semibold pointer-coarse:min-h-11",
                  id === current ? "border-accent-text text-fg-strong" : "border-transparent text-fg-secondary hover:bg-raised",
                )}
              >
                <CodecIcon name={icon} className="shrink-0" />
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
