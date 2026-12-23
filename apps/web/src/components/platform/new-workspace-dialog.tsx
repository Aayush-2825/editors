"use client";

import * as React from "react";
import { isValidWorkspaceSlug, SETUP_FEE_STATUSES, type SetupFeeStatus } from "@repo/shared";
import { CheckField } from "@/components/share/link-settings";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { api } from "@/lib/api-client";
import { SETUP_FEE } from "./status";

const slugOf = (name: string) =>
  name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);

/** Makes a workspace and mails its owner; answers with the link of that invitation. */
export function NewWorkspaceDialog({ onCreated, onClose }: { onCreated: (name: string, inviteUrl: string) => void; onClose: () => void }) {
  const [name, setName] = React.useState("");
  const [slug, setSlug] = React.useState("");
  const [ownerName, setOwnerName] = React.useState("");
  const [ownerEmail, setOwnerEmail] = React.useState("");
  const [setupFeeStatus, setSetupFeeStatus] = React.useState<SetupFeeStatus>("pending");
  const [payoutsEnabled, setPayoutsEnabled] = React.useState(false);
  const isReady =
    name.trim().length >= 2 && isValidWorkspaceSlug(slug) && ownerName.trim() !== "" && /^[^@\s]+@[^@\s]+$/.test(ownerEmail.trim());

  return (
    <FormDialog
      title="New workspace"
      description="Its owner is mailed an invitation."
      submitLabel="Create workspace"
      ready={isReady}
      failure="The workspace could not be created. Try again."
      onClose={onClose}
      onSubmit={async () => {
        const created = await api.createPlatformWorkspace({
          name: name.trim(),
          slug,
          ownerName: ownerName.trim(),
          ownerEmail: ownerEmail.trim().toLowerCase(),
          setupFeeStatus,
          payoutsEnabled,
        });
        onCreated(created.workspace.name, `${window.location.origin}/accept-invite?id=${encodeURIComponent(created.ownerInvitation.id)}`);
      }}
    >
      <Field label="Agency name">
        {(id) => (
          <Input
            flat
            id={id}
            maxLength={100}
            value={name}
            onChange={(event) => {
              // The address follows the name until someone writes their own.
              if (slug === slugOf(name)) setSlug(slugOf(event.target.value));
              setName(event.target.value);
            }}
          />
        )}
      </Field>
      <Field label="Address (lowercase letters, numbers and hyphens)">
        {(id) => (
          <Input
            flat
            id={id}
            value={slug}
            aria-invalid={slug && !isValidWorkspaceSlug(slug) ? true : undefined}
            onChange={(event) => setSlug(event.target.value.toLowerCase())}
          />
        )}
      </Field>
      <Field label="Owner name">
        {(id) => <Input flat id={id} maxLength={100} value={ownerName} onChange={(event) => setOwnerName(event.target.value)} />}
      </Field>
      <Field label="Owner email">
        {(id) => <Input flat id={id} type="email" value={ownerEmail} onChange={(event) => setOwnerEmail(event.target.value)} />}
      </Field>
      <Field label="Setup fee">
        {(id) => (
          <Select id={id} value={setupFeeStatus} onChange={(event) => setSetupFeeStatus(event.target.value as SetupFeeStatus)}>
            {SETUP_FEE_STATUSES.map((value) => (
              <option key={value} value={value}>
                {SETUP_FEE[value]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <CheckField checked={payoutsEnabled} onChange={setPayoutsEnabled}>
        Editor payouts
      </CheckField>
    </FormDialog>
  );
}
