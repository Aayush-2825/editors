import * as React from "react";
import type { WorkspaceRole } from "@repo/shared";
import { cn } from "../lib/utils";

const ROLE_META: Record<
  WorkspaceRole,
  { label: string; dotClass: string }
> = {
  platform_admin: {
    label: "Platform Admin",
    dotClass: "bg-studio-red",
  },
  agency_owner: {
    label: "Agency Owner",
    dotClass: "bg-[#E57A35]",
  },
  project_manager: {
    label: "Project Manager",
    dotClass: "bg-[#5B8DEF]",
  },
  editor: {
    label: "Editor",
    dotClass: "bg-[#9B6DF0]",
  },
  scriptwriter: {
    label: "Scriptwriter",
    dotClass: "bg-[#2CB5AC]",
  },
  client_reviewer: {
    label: "Client Reviewer",
    dotClass: "bg-[#34A873]",
  },
};

export interface RoleBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  role: WorkspaceRole;
}

export function RoleBadge({ role, className, ...props }: RoleBadgeProps) {
  const meta = ROLE_META[role];

  return (
    <span
      data-slot="role-badge"
      data-role={role}
      className={cn(
        "inline-flex items-center gap-2 text-xs font-medium text-foreground whitespace-nowrap",
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 shrink-0 rounded-full", meta.dotClass)}
      />
      <span>{meta.label}</span>
    </span>
  );
}
