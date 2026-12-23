"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import { useCopy } from "@/lib/use-copy";
import { useGuestShare } from "@/lib/use-guest-share";

const EMPTY = { name: "", email: "", passcode: "" };
type Entry = typeof EMPTY;

const isComplete = ({ name, email }: Entry) => name.trim() !== "" && /^[^@\s]+@[^@\s]+$/.test(email.trim());

/** Signs the person in to this link, and reads it again as them. */
function useEnter() {
  const { token, reload } = useGuestShare();
  return async ({ name, email, passcode }: Entry) => {
    await api.createGuestSession(token, {
      name: name.trim(),
      email: email.trim(),
      ...(passcode ? { passcode } : {}),
    });
    await reload();
  };
}

function EntryFields({ value, onChange }: { value: Entry; onChange: (change: Partial<Entry>) => void }) {
  return (
    <>
      <Field label="Your name">
        {(id) => (
          <Input flat id={id} required maxLength={100} autoComplete="name" value={value.name} onChange={(event) => onChange({ name: event.target.value })} />
        )}
      </Field>
      <Field label="Your email">
        {(id) => (
          <Input flat id={id} type="email" required autoComplete="email" value={value.email} onChange={(event) => onChange({ email: event.target.value })} />
        )}
      </Field>
    </>
  );
}

/** Asks who someone is before their first comment or decision. */
export function EntryDialog({ onEntered, onClose }: { onEntered?: () => void; onClose: () => void }) {
  const enter = useEnter();
  const [value, setValue] = React.useState(EMPTY);
  return (
    <FormDialog
      title="Who is reviewing?"
      description="The studio sees your name and email with what you write."
      submitLabel="Continue"
      ready={isComplete(value)}
      failure="Could not start your review. Try again."
      onClose={onClose}
      onSubmit={async () => {
        await enter(value);
        onEntered?.();
      }}
    >
      <EntryFields value={value} onChange={(change) => setValue((current) => ({ ...current, ...change }))} />
    </FormDialog>
  );
}

/** The whole page of a link with a passcode, until it has been entered. */
export function PasscodeEntry() {
  const enter = useEnter();
  const { errorCopy } = useCopy();
  const [value, setValue] = React.useState(EMPTY);
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const change = (next: Partial<Entry>) => setValue((current) => ({ ...current, ...next }));
  return (
    <form
      className="mx-auto flex w-full max-w-sm flex-col gap-4 py-6"
      onSubmit={async (event) => {
        event.preventDefault();
        if (sending) return;
        setSending(true);
        setError(null);
        try {
          await enter(value);
        } catch (reason) {
          setError(errorCopy(reason, "Could not open the review. Try again."));
          setSending(false);
        }
      }}
    >
      <div className="flex flex-col gap-1">
        <h1 className="text-h2 text-fg-strong">This review has a passcode</h1>
        <p className="text-fg-secondary">The studio that sent you the link has it. They see your name and email with what you write.</p>
      </div>
      <EntryFields value={value} onChange={change} />
      <Field label="Passcode">
        {(id) => (
          <Input
            flat
            id={id}
            type="password"
            required
            maxLength={64}
            autoComplete="off"
            aria-invalid={error ? true : undefined}
            value={value.passcode}
            onChange={(event) => change({ passcode: event.target.value })}
          />
        )}
      </Field>
      {error ? (
        <p role="alert" className="text-body text-status-urgent-fg">
          {error}
        </p>
      ) : null}
      <Button flat variant="primary" type="submit" loading={sending} inert={!isComplete(value) || value.passcode === ""}>
        Open the review
      </Button>
    </form>
  );
}
