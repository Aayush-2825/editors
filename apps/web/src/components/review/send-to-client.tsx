"use client";

import * as React from "react";
import { LinkDialog } from "@/components/share/link-dialog";
import { dayProblem, linkProblems, LinkSettings, type LinkSettingsValue } from "@/components/share/link-settings";
import { ActionButton } from "@/components/ui/action-button";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, type Perm } from "@/lib/api-client";
import { endOfDay, today } from "@/lib/hierarchy";
import { offersSendToClient } from "@/lib/perm";
import { useFieldErrors } from "@/lib/use-field-errors";
import { useIntent } from "@/lib/use-intent";
import { asPerson, PeoplePicker, useCandidates } from "./people-picker";

const NOBODY: ReadonlySet<string> = new Set();
const MAX_EMAILS = 10;
const ADDRESS = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Addresses as people type or paste them: by commas, spaces or lines. */
export const splitEmails = (text: string) => [
  ...new Set(
    text
      .split(/[\s,;]+/)
      .filter(Boolean)
      .map((email) => email.toLowerCase()),
  ),
];

const listed = (names: readonly string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export interface SendToClientProps {
  version: { id: string; versionNumber: number; _perm: Perm };
  /** False while a review is open, the file is not ready or the video is archived. */
  available: boolean;
  /** Whether links may be made to this video: an address gets one. */
  canInvite: boolean;
  /** The page already offers its one primary action elsewhere. */
  hasPrimary?: boolean;
  refresh: () => Promise<unknown>;
}

/** "Send to client": shows the version to the client and asks for their review, in one step. */
export function SendToClient({ version, available, canInvite, hasPrimary = false, refresh }: SendToClientProps) {
  const [asking, setAsking] = React.useState(false);
  const [sent, setSent] = React.useState<{ to: string; url: string } | null>(null);
  return (
    <>
      {available && offersSendToClient(version._perm) ? (
        <ActionButton
          flat
          action="request_review_client"
          perm={version._perm}
          variant={hasPrimary ? "secondary" : "primary"}
          onPress={() => setAsking(true)}
        >
          Send to client
        </ActionButton>
      ) : null}
      {asking ? (
        <SendDialog version={version} canInvite={canInvite} refresh={refresh} onSent={setSent} onClose={() => setAsking(false)} />
      ) : null}
      {sent ? <LinkDialog title="Sent to the client" description={sent.to} url={sent.url} onClose={() => setSent(null)} /> : null}
    </>
  );
}

function SendDialog({
  version,
  canInvite,
  refresh,
  onSent,
  onClose,
}: Omit<SendToClientProps, "available" | "hasPrimary"> & { onSent: (sent: { to: string; url: string }) => void; onClose: () => void }) {
  const { push } = useToast();
  const intent = useIntent();
  const contacts = useCandidates(version.id, "client");
  const [chosen, setChosen] = React.useState(NOBODY);
  const [addresses, setAddresses] = React.useState("");
  const [message, setMessage] = React.useState("");
  const [due, setDue] = React.useState("");
  const [link, setLink] = React.useState<LinkSettingsValue>({
    canComment: true,
    canApprove: true,
    canDownload: false,
    passcode: "",
    expires: "",
  });
  const emails = splitEmails(addresses);
  const wrong = emails.filter((email) => !ADDRESS.test(email));
  const hasLink = emails.length > 0;
  const lateness = dayProblem(due);
  const badAddresses = wrong.length
    ? `Not an email address: ${wrong.join(", ")}`
    : emails.length > MAX_EMAILS
      ? `Send to ${MAX_EMAILS} addresses at most.`
      : null;
  const nobody = chosen.size + emails.length > 0 ? null : canInvite ? "Choose a client contact, or add an email address." : "Choose a client contact.";
  const { errors, check } = useFieldErrors({
    nobody,
    addresses: badAddresses,
    due: lateness,
    ...(hasLink ? linkProblems(link) : { passcode: null, expires: null }),
  });

  return (
    <FormDialog
      title={`Send v${version.versionNumber} to the client`}
      description={`The client will see v${version.versionNumber}. It stays visible after a cancel.`}
      submitLabel="Send to client"
      check={check}
      failure="It could not be sent. Try again."
      onClose={onClose}
      onSubmit={async () => {
        const words = message.trim();
        const dueAt = endOfDay(due);
        const expiresAt = endOfDay(link.expires);
        const passcode = link.passcode.trim();
        try {
          const { shareLink } = await intent(
            {
              expectedRowVersion: version._perm.rowVersion!,
              clientUserIds: [...chosen],
              guestEmails: emails,
              ...(words ? { message: words } : {}),
              ...(dueAt ? { dueAt } : {}),
              ...(hasLink
                ? {
                    link: {
                      canComment: link.canComment,
                      canDownload: link.canDownload,
                      ...(passcode ? { passcode } : {}),
                      ...(expiresAt ? { expiresAt } : {}),
                    },
                  }
                : {}),
            },
            (body, key) => api.sendToClient(version.id, body, key),
          );
          const names = contacts.data?.filter(({ userId }) => chosen.has(userId)).map(({ name }) => name) ?? [];
          const to = `${listed([...names, ...emails])} will get an email.`;
          if (shareLink?.url) onSent({ to, url: shareLink.url });
          else push({ message: `Sent. ${to}`, tone: "success" });
        } finally {
          await refresh().catch(() => undefined);
        }
      }}
    >
      <PeoplePicker
        label="Client contacts"
        people={contacts.data?.map(asPerson)}
        error={contacts.error}
        onRetry={() => void contacts.refetch()}
        chosen={chosen}
        onChange={setChosen}
        empty={
          canInvite
            ? "No client contact has access to this project. Add an email address below."
            : "Nobody can review this yet. Give a client contact access to the project."
        }
        problem={errors.nobody}
      />
      {canInvite ? (
        <Field label="Email addresses (optional)" error={badAddresses}>
          {(id, invalid) => (
            <Textarea
              id={id}
              {...invalid}
              rows={2}
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={addresses}
              onChange={(event) => setAddresses(event.target.value)}
            />
          )}
        </Field>
      ) : null}
      {hasLink ? (
        <details>
          <summary className="flex min-h-control-flat cursor-pointer items-center text-body-sm font-semibold text-fg-primary pointer-coarse:min-h-11">
            Link settings
          </summary>
          <div className="flex flex-col gap-4 pt-2">
            <LinkSettings
              value={link}
              onChange={(change) => setLink((current) => ({ ...current, ...change }))}
              permissions={["canComment", "canDownload"]}
            />
          </div>
        </details>
      ) : null}
      <Field label="Due date (optional)" error={lateness}>
        {(id, invalid) => <Input flat id={id} {...invalid} type="date" min={today()} value={due} onChange={(event) => setDue(event.target.value)} />}
      </Field>
      <Field label="Message (optional)">
        {(id) => <Textarea id={id} rows={3} maxLength={2000} value={message} onChange={(event) => setMessage(event.target.value)} />}
      </Field>
    </FormDialog>
  );
}
