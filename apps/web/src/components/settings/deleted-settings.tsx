"use client";

import { useQuery } from "@tanstack/react-query";
import { PURGE_AFTER_DAYS } from "@repo/shared";
import { getDeletedBytes } from "@/components/deleted/deleted-api";
import { DeletedList } from "@/components/deleted/deleted-list";
import { useWorkspaceSession } from "@/components/providers";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { SkeletonRows } from "@/components/ui/skeleton";
import { storageSize } from "@/lib/money";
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
        <h1 className="mb-2 text-h1 text-fg-strong">Recently deleted</h1>
        {!perm ? (
          <SkeletonRows />
        ) : offers(perm, "manage_projects") ? (
          <div className="flex flex-col gap-4">
            <p className="max-w-2xl text-body-sm text-fg-secondary">
              Deleted projects and folders are kept for {PURGE_AFTER_DAYS} days. What was deleted from a project is in that
              project&rsquo;s own list.
            </p>
            {perm.actions.includes("view_billing") ? <StorageTaken /> : null}
            <DeletedList
              emptyMessage="No deleted projects or folders."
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

/** For who sees billing. Nothing is said when there is none or it could not be read: the list does not need it. */
function StorageTaken() {
  // Under the lists, which are read again when one of them has been restored.
  const { data } = useQuery({ queryKey: ["deleted", "bytes"], queryFn: ({ signal }) => getDeletedBytes(signal), staleTime: 0 });
  return data ? (
    <p className="text-body-sm text-fg-secondary">{`Deleted files across the whole workspace take ${storageSize(data)} of your storage until they are removed for good. This includes what was deleted from inside projects, which is not listed here.`}</p>
  ) : null;
}
