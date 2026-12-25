"use client";

import { FormDialog, useToast } from "@/components/ui";
import { api } from "@/lib/api-client";
import { teamErrorCopy, withCopy } from "./team-copy";

export function WithdrawDialog({
  id,
  about,
  onDone,
  onClose,
}: {
  id: string;
  /** Which one, in words without an address. */
  about: string;
  onDone: () => void;
  onClose: () => void;
}) {
  const { push } = useToast();
  return (
    <FormDialog
      title="Withdraw this invitation?"
      description={`${about}. The link in it stops working.`}
      submitLabel="Withdraw invitation"
      destructive
      onClose={onClose}
      onSubmit={async () => {
        try {
          await withCopy(api.revokeInvitation(id), (error) =>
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
