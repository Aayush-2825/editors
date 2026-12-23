"use client";

import * as React from "react";
import type { DecideReviewRequestInput } from "@repo/shared";
import { ActionButton } from "@/components/ui/action-button";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { ApiClientError, type Perm } from "@/lib/api-client";
import { useCopy } from "@/lib/use-copy";
import { useIntent } from "@/lib/use-intent";

export interface DecideActionsProps {
  versionNumber: number;
  /** The version's `_perm`: the only thing that decides whether these are shown. */
  perm: Perm | undefined;
  /** Of the open request, for staff. Clients and guests do not send it: their retry must not go stale. */
  expectedRowVersion?: number;
  send: (input: DecideReviewRequestInput, idempotencyKey: string) => Promise<unknown>;
  /** Reads the version again, after a decision and after a refusal that says it changed. */
  refresh: () => Promise<unknown>;
  /** Opens with the form for changes, for someone who pressed it before they had shown who they are. */
  startAsking?: boolean;
}

/** `email_unverified`: the browser holds another guest by now, and the page still shows the one before. */
const hasChanged = (error: unknown) =>
  error instanceof ApiClientError && (error.status === 409 || error.status === 404 || error.reason === "email_unverified");

/** Request changes and Approve. Approve is the one primary action of the page while it is offered. */
export function DecideActions({ versionNumber, perm, expectedRowVersion, send, refresh, startAsking = false }: DecideActionsProps) {
  const { push } = useToast();
  const { errorCopy } = useCopy();
  const intent = useIntent();
  const [sending, setSending] = React.useState(false);
  const [asking, setAsking] = React.useState(startAsking);
  // Outlives the dialog: someone else's decision must not cost what was typed.
  const [reason, setReason] = React.useState("");

  /** True when it was taken; false when the review had changed meanwhile. Anything else is thrown. */
  const decide = async (decision: DecideReviewRequestInput, done: string) => {
    let isTaken = true;
    try {
      await intent({ ...decision, ...(expectedRowVersion === undefined ? {} : { expectedRowVersion }) }, send);
      push({ message: done, tone: "success" });
    } catch (error) {
      if (!hasChanged(error)) throw error;
      isTaken = false;
      push({ message: errorCopy(error), tone: "urgent" });
    }
    // The answer stands whether or not the page can be read again.
    await refresh().catch(() => undefined);
    return isTaken;
  };

  return (
    <>
      <ActionButton flat action="request_changes" perm={perm} onPress={() => setAsking(true)}>
        Request changes
      </ActionButton>
      <ActionButton
        flat
        action="approve"
        perm={perm}
        variant="primary"
        confirmLabel="Confirm approval"
        loading={sending}
        onPress={async () => {
          setSending(true);
          try {
            await decide({ decision: "approve" }, "Your approval is recorded.");
          } catch (error) {
            push({ message: errorCopy(error, "Could not approve. Try again."), tone: "urgent" });
          } finally {
            setSending(false);
          }
        }}
      >
        {`Approve v${versionNumber}`}
      </ActionButton>
      {asking ? (
        <FormDialog
          title={`Request changes to v${versionNumber}`}
          submitLabel="Request changes"
          failure="Could not request changes. Try again."
          onClose={() => setAsking(false)}
          onSubmit={async () => {
            const text = reason.trim();
            const isTaken = await decide(
              { decision: "request_changes", ...(text ? { reason: text } : {}) },
              "Your request for changes is sent.",
            );
            if (isTaken) setReason("");
          }}
        >
          <Field label="What should change?">
            {(id) => (
              <Textarea id={id} value={reason} maxLength={2000} rows={4} onChange={(event) => setReason(event.target.value)} />
            )}
          </Field>
        </FormDialog>
      ) : null}
    </>
  );
}
