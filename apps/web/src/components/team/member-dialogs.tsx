"use client";

import * as React from "react";
import { FormDialog, useToast } from "@/components/ui";
import { api, type WorkspaceMemberRow } from "@/lib/api-client";
import { useFieldErrors } from "@/lib/use-field-errors";
import { clientProblem, membershipBody, MembershipFields, type Clients, type Membership } from "./membership-fields";
import { ProjectPicker } from "./project-picker";
import { teamErrorCopy, withCopy } from "./team-copy";

interface MemberDialogProps {
  member: WorkspaceMemberRow;
  onDone: () => void;
  onClose: () => void;
}

export function ChangeRoleDialog({
  member,
  clients,
  canGrantPrivileged,
  onDone,
  onClose,
}: MemberDialogProps & { clients: Clients; canGrantPrivileged: boolean }) {
  const { push } = useToast();
  const [membership, setMembership] = React.useState<Membership>({
    role: member.role,
    employmentType: member.employmentType,
    clientId: member.clientId ?? "",
    projectIds: member.projectIds,
  });
  const { errors, check } = useFieldErrors({ client: clientProblem(membership) });
  return (
    <FormDialog
      title={`Change the role of ${member.name}`}
      submitLabel="Change role"
      check={check}
      onClose={onClose}
      onSubmit={async () => {
        await withCopy(api.updateMemberRole(member.id, membershipBody(membership)), (error) =>
          teamErrorCopy(error, "The role could not be changed. Try again."),
        );
        push({ message: `The role of ${member.name} was changed.`, tone: "success" });
        onDone();
      }}
    >
      <MembershipFields value={membership} onChange={setMembership} clients={clients} canGrantPrivileged={canGrantPrivileged} problem={errors.client} />
    </FormDialog>
  );
}

export function ProjectAccessDialog({ member, clientId, onDone, onClose }: MemberDialogProps & { clientId: string }) {
  const { push } = useToast();
  const [projectIds, setProjectIds] = React.useState(member.projectIds);
  return (
    <FormDialog
      title={`Projects ${member.name} can see`}
      submitLabel="Save"
      onClose={onClose}
      onSubmit={async () => {
        await withCopy(api.updateClientAccess(member.id, projectIds), (error) =>
          teamErrorCopy(error, "The projects could not be changed. Try again."),
        );
        push({ message: `The projects of ${member.name} were changed.`, tone: "success" });
        onDone();
      }}
    >
      <ProjectPicker clientId={clientId} value={projectIds} onChange={setProjectIds} />
    </FormDialog>
  );
}

export function RemoveMemberDialog({ member, onDone, onClose }: MemberDialogProps) {
  const { push } = useToast();
  return (
    <FormDialog
      title={`Remove ${member.name}?`}
      description="They can no longer open this workspace. What they made stays."
      submitLabel="Remove"
      destructive
      onClose={onClose}
      onSubmit={async () => {
        await withCopy(api.removeMember(member.id), (error) =>
          teamErrorCopy(error, "This person could not be removed. Try again."),
        );
        push({ message: `${member.name} was removed from the workspace.`, tone: "success" });
        onDone();
      }}
    />
  );
}
