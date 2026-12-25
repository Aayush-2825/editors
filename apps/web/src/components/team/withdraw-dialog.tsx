"use client";

import { FormDialog, useToast } from "@/components/ui";
import { api, type WorkspaceInvitationRow } from "@/lib/api-client";
import { teamErrorCopy, withCopy } from "./team-copy";

export function WithdrawDialog({
  invitation,
  onDone,
  onClose,
}: {
  invitation: WorkspaceInvitationRow;
  onDone: () => void;
  onClose: () => void;
}) {
  const { push } = useToast();
  return (
    <FormDialog
      title="Withdraw this invitation?"
      description="The link in it stops working."
      submitLabel="Withdraw invitation"
      destructive
      onClose={onClose}
      onSubmit={async () => {
        try {
          await withCopy(api.revokeInvitation(invitation.id), (error) =>
            teamErrorCopy(error, "The invitation could not be withdrawn. Try again."),
          );
        } finally {
          onDone();
        }
        push({ message: "Invitation withdrawn.", tone: "success" });
      }}
    />
  );
}
