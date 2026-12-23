"use client";

import { AuditList } from "@/components/audit/audit-list";
import { useWorkspaceSession } from "@/components/providers";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { SkeletonRows } from "@/components/ui/skeleton";
import { SettingsPanes } from "./settings-panes";

export function AuditSettings() {
  const workspace = useWorkspaceSession()?.currentWorkspace;
  return (
    <AppStudioFrame
      density="comfortable"
      mode="tenant"
      workspaceName={workspace?.workspace.name ?? "Studio"}
      breadcrumbs={[{ label: "Settings" }, { label: "Audit log" }]}
    >
      <SettingsPanes current="audit">
        {!workspace ? (
          <SkeletonRows />
        ) : workspace._perm.actions.includes("view_team") ? (
          <AuditList />
        ) : (
          <p className="text-body-sm text-fg-secondary">Only owners and project managers can see the audit log.</p>
        )}
      </SettingsPanes>
    </AppStudioFrame>
  );
}
