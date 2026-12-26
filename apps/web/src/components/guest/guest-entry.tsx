"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { api, ApiClientError } from "@/lib/api-client";
import { useCopy } from "@/lib/use-copy";
import { emailProblem, useFieldErrors } from "@/lib/use-field-errors";
import { useGuestShare } from "@/lib/use-guest-share";

const EMPTY = { name: "", email: "", passcode: "" };
type Entry = typeof EMPTY;

const problemsOf = ({ name, email }: Entry) => ({
  name: name.trim() ? null : "Enter your name.",
  email: emailProblem(email),
});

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

function EntryFields({
  value,
  errors,
  onChange,
}: {
  value: Entry;
  errors: { name?: string | null; email?: string | null };
  onChange: (change: Partial<Entry>) => void;
}) {
  return (
    <>
      <Field label="Your name" error={errors.name}>
        {(id, invalid) => (
          <Input flat id={id} {...invalid} required maxLength={100} autoComplete="name" value={value.name} onChange={(event) => onChange({ name: event.target.value })} />
        )}
      </Field>
      <Field label="Your email" error={errors.email}>
        {(id, invalid) => (
          <Input flat id={id} {...invalid} type="email" required autoComplete="email" value={value.email} onChange={(event) => onChange({ email: event.target.value })} />
        )}
      </Field>
    </>
  );
}

/** Asks who someone is before their first comment or decision. */
export function EntryDialog({ onEntered, onClose }: { onEntered?: () => void; onClose: () => void }) {
  const enter = useEnter();
  const [value, setValue] = React.useState(EMPTY);
  const { errors, check } = useFieldErrors(problemsOf(value));
  return (
    <FormDialog
      title="Who is reviewing?"
      description="The studio sees your name and email with what you write."
      submitLabel="Continue"
      check={check}
      failure="Could not start your review. Try again."
      onClose={onClose}
      onSubmit={async () => {
        await enter(value);
        onEntered?.();
      }}
    >
      <EntryFields value={value} errors={errors} onChange={(change) => setValue((current) => ({ ...current, ...change }))} />
    </FormDialog>
  );
}

/** The whole page of a link with a passcode, until it has been entered. */
export function PasscodeEntry() {
  const enter = useEnter();
  const { errorCopy } = useCopy();
  const [value, setValue] = React.useState(EMPTY);
  const [sending, setSending] = React.useState(false);
  const passcodeRef = React.useRef<HTMLInputElement>(null);
  const [error, setError] = React.useState<string | null>(null);
  /** The passcode that the server refused, until another one is typed. */
  const [wrong, setWrong] = React.useState<{ passcode: string; copy: string } | null>(null);
  const change = (next: Partial<Entry>) => setValue((current) => ({ ...current, ...next }));
  const { errors, check } = useFieldErrors({ ...problemsOf(value), passcode: value.passcode ? null : "Enter the passcode." });
  return (
    <form
      noValidate
      className="mx-auto flex w-full max-w-sm flex-col gap-4 py-6"
      onSubmit={async (event) => {
        event.preventDefault();
        if (sending) return;
        setError(null);
        setWrong(null);
        if (!check(event.currentTarget)) return;
        setSending(true);
        try {
          await enter(value);
        } catch (reason) {
          const copy = errorCopy(reason, "Could not open the review. Try again.");
          if (reason instanceof ApiClientError && reason.code === "INVALID_PASSCODE") {
            setWrong({ passcode: value.passcode, copy });
            passcodeRef.current?.focus();
          } else setError(copy);
          setSending(false);
        }
      }}
    >
      <div className="flex flex-col gap-1">
        <h1 className="text-h2 text-fg-strong">This review has a passcode</h1>
        <p className="text-fg-secondary">The studio that sent you the link has it. They see your name and email with what you write.</p>
      </div>
      <EntryFields value={value} errors={errors} onChange={change} />
      <Field label="Passcode" error={wrong?.passcode === value.passcode ? wrong.copy : errors.passcode}>
        {(id, invalid) => (
          <Input
            flat
            ref={passcodeRef}
            id={id}
            {...invalid}
            type="password"
            required
            maxLength={64}
            autoComplete="off"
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
      <Button flat variant="primary" type="submit" loading={sending}>
        Open the review
      </Button>
    </form>
  );
}
