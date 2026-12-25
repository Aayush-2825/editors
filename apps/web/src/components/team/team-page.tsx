"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { UsersIcon } from "lucide-react";
import { NewClientDialog } from "@/components/hierarchy/new-client-dialog";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { EmptyState, ErrorState, PageHeader, type HeaderAction } from "@/components/ui";
import type { WorkspaceCurrentResponse } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { locked, offers } from "@/lib/perm";
import { readOnlyReason } from "@/lib/reason-copy";
import { fetchAllClients } from "@/lib/use-cursor-list";
import { useStudioOnly } from "@/lib/use-studio-only";
import { InviteDialog } from "./invite-dialog";
import { MembersTab } from "./members-tab";

/** `/team`: who works here and with whom (HUB-PLAN B8a). */
export function TeamPage() {
  const queryClient = useQueryClient();
  const { workspace, isKnown, isStudio } = useStudioOnly();
  if (!isKnown || !isStudio) return null;
  return (
    <AppStudioFrame mode="tenant" workspaceName="Studio" breadcrumbs={[{ label: "Team" }]} pageTitle="Team">
      {workspace === undefined ? (
        <ErrorState
          flat
          message="Could not load the team."
          onRetry={() => void queryClient.invalidateQueries({ queryKey: ["workspace-current"] })}
        />
      ) : offers(workspace._perm, "view_team") ? (
        <Team workspace={workspace} />
      ) : (
        <EmptyState
          flat
          icon={<UsersIcon strokeWidth={ICON_STROKE} />}
          message="Only the owner and project managers can see the team."
        />
      )}
    </AppStudioFrame>
  );
}

function Team({ workspace }: { workspace: WorkspaceCurrentResponse }) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = React.useState<"member" | "client" | null>(null);
  const { _perm: perm, actor } = workspace;
  // All of them: they name the clients of members and fill the picker.
  const clients = useQuery({ queryKey: ["clients", "all"], queryFn: fetchAllClients });
  const readAgain = () => {
    for (const queryKey of [["team"], ["members"]]) void queryClient.invalidateQueries({ queryKey });
  };

  const disabledReason = locked(perm, "manage_team") ? readOnlyReason(perm.actions.includes("view_billing")) : undefined;
  const add = (label: string, what: "member" | "client"): HeaderAction => ({ label, disabledReason, onClick: () => setAdding(what) });
  const canManage = offers(perm, "manage_team");

  return (
    <div className="flex min-w-0 flex-col gap-6 pt-4">
      <PageHeader
        flat
        title="Team"
        primaryAction={canManage ? add("Invite member", "member") : undefined}
        secondaryActions={canManage ? [add("New client", "client")] : []}
      />
      <MembersTab me={actor.userId} perm={perm} clients={clients.data} onChanged={readAgain} />
      {adding === "member" ? (
        <InviteDialog
          clients={clients.data}
          canGrantPrivileged={offers(perm, "grant_privileged_role")}
          onSent={readAgain}
          onClose={() => setAdding(null)}
        />
      ) : null}
      {adding === "client" ? <NewClientDialog onClose={() => setAdding(null)} /> : null}
    </div>
  );
}
