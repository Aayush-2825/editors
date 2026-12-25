"use client";

import { PURGE_AFTER_DAYS } from "@repo/shared";
import { DeletedList } from "@/components/deleted/deleted-list";
import { useWorkspaceSession } from "@/components/providers";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { SkeletonRows } from "@/components/ui/skeleton";
import { locked, offers } from "@/lib/perm";
import { readOnlyReason } from "@/lib/reason-copy";
import { SettingsPanes } from "./settings-panes";

export function DeletedSettings() {
  const workspace = useWorkspaceSession()?.currentWorkspace;
  const perm = workspace?._perm;
  return (
    <AppStudioFrame
      density="comfortable"
      mode="tenant"
      workspaceName={workspace?.workspace.name ?? "Studio"}
      breadcrumbs={[{ label: "Settings" }, { label: "Recently deleted" }]}
    >
      <SettingsPanes current="deleted">
        {!perm ? (
          <SkeletonRows />
        ) : offers(perm, "manage_projects") ? (
          <div className="flex flex-col gap-4">
            <p className="max-w-2xl text-body-sm text-fg-secondary">
              Deleted projects and folders are kept for {PURGE_AFTER_DAYS} days. What was deleted from a project is in that
              project&rsquo;s own list.
            </p>
            <DeletedList
              readOnly={locked(perm, "manage_projects") ? readOnlyReason(perm.actions.includes("view_billing")) : undefined}
            />
          </div>
        ) : (
          <p className="text-body-sm text-fg-secondary">Only owners and project managers can see deleted projects.</p>
        )}
      </SettingsPanes>
    </AppStudioFrame>
  );
}
