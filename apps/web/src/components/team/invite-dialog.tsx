"use client";

import * as React from "react";
import { Field, FormDialog, Input, useToast } from "@/components/ui";
import { api } from "@/lib/api-client";
import { emailProblem, useFieldErrors } from "@/lib/use-field-errors";
import { clientProblem, membershipBody, MembershipFields, type Clients, type Membership } from "./membership-fields";
import { inviteErrorCopy, withCopy } from "./team-copy";

/** Somebody new, by the address the invitation goes to. */
export function InviteDialog({
  clients,
  canGrantPrivileged,
  onSent,
  onClose,
}: {
  clients: Clients;
  canGrantPrivileged: boolean;
  onSent: () => void;
  onClose: () => void;
}) {
  const { push } = useToast();
  const [email, setEmail] = React.useState("");
  const [membership, setMembership] = React.useState<Membership>({
    role: "editor",
    employmentType: "in_house",
    clientId: "",
    projectIds: [],
  });

  const { errors, check } = useFieldErrors({ address: emailProblem(email), client: clientProblem(membership) });

  return (
    <FormDialog
      title="Invite member"
      submitLabel="Send invitation"
      check={check}
      onClose={onClose}
      onSubmit={async () => {
        await withCopy(
          api.createInvitation({ email: email.trim().toLowerCase(), ...membershipBody(membership) }),
          (error) => inviteErrorCopy(error, membership.role),
        );
        push({ message: "Invitation sent.", tone: "success" });
        onSent();
      }}
    >
      <Field label="Email" error={errors.address}>
        {(id, invalid) => (
          <Input flat id={id} {...invalid} type="email" required autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} />
        )}
      </Field>
      <MembershipFields value={membership} onChange={setMembership} clients={clients} canGrantPrivileged={canGrantPrivileged} problem={errors.client} />
    </FormDialog>
  );
}
