"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { UsersIcon } from "lucide-react";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { NewClientDialog } from "@/components/hierarchy/new-client-dialog";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import {
  EmptyState,
  ErrorState,
  PageHeader,
  UnderlineTabs,
  UnderlineTabsContent,
  UnderlineTabsList,
  UnderlineTabsTrigger,
  type HeaderAction,
} from "@/components/ui";
import type { WorkspaceCurrentResponse } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { locked, offers } from "@/lib/perm";
import { readOnlyReason } from "@/lib/reason-copy";
import { fetchAllClients } from "@/lib/use-cursor-list";
import { useStudioOnly } from "@/lib/use-studio-only";
import { InviteDialog } from "./invite-dialog";
import { MembersTab } from "./members-tab";
import { PersonPanel } from "./person-panel";
import { useWorkloadUrl } from "./use-workload-url";
import { WorkloadTab } from "./workload-tab";

const TAB = parseAsStringLiteral(["members", "workload"]).withDefault("members");

/** `/team`: who works here and with whom (HUB-PLAN B8a), and what they have on (B8b). */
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

  const members = <MembersTab me={actor.userId} perm={perm} clients={clients.data} onChanged={readAgain} />;
  const canSeeWorkload = offers(perm, "view_team_workload");
  const [tab, setTab] = useQueryState("tab", TAB);
  const { url, setUrl } = useWorkloadUrl();

  return (
    <div className="flex min-w-0 gap-6">
      <div className="flex min-w-0 flex-1 flex-col gap-6 pt-4">
        <PageHeader
          flat
          title="Team"
          primaryAction={canManage ? add("Invite member", "member") : undefined}
          secondaryActions={canManage ? [add("New client", "client")] : []}
        />
        {canSeeWorkload ? (
          <UnderlineTabs
            value={tab}
            onValueChange={(next) => void setTab(next === "workload" ? next : null)}
            className="flex min-w-0 flex-col gap-4"
          >
            <UnderlineTabsList aria-label="Team">
              <UnderlineTabsTrigger value="members">Members</UnderlineTabsTrigger>
              <UnderlineTabsTrigger value="workload">Workload</UnderlineTabsTrigger>
            </UnderlineTabsList>
            <UnderlineTabsContent value="members" className="min-w-0">
              {members}
            </UnderlineTabsContent>
            <UnderlineTabsContent value="workload" className="min-w-0">
              <WorkloadTab clients={clients.data} />
            </UnderlineTabsContent>
          </UnderlineTabs>
        ) : (
          members
        )}
      </div>
      {canSeeWorkload && tab === "workload" && url.person ? (
        <PersonPanel key={url.person} userId={url.person} onClose={() => void setUrl({ person: null })} />
      ) : null}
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
