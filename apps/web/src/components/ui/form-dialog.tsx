"use client";

import * as React from "react";
import { useCopy } from "@/lib/use-copy";
import { Button } from "./button";
import { Dialog, DialogContent } from "./dialog";

export interface FormDialogProps {
  title: string;
  description?: string;
  submitLabel: string;
  /** False while something needed is missing. Where that is not plain to see, use `check`. */
  ready?: boolean;
  /** Before sending: false after saying what is missing at its field (`useFieldErrors`). */
  check?: (form: HTMLFormElement) => boolean;
  /** For a field that the server refuses: the id of what is said then. */
  errorId?: string;
  destructive?: boolean;
  /** From the fixed copy map: why it cannot be done now. */
  disabledReason?: string;
  /** Said when the server gives no reason that has copy of its own. */
  failure?: string;
  /** Rejects with what went wrong, which is shown here; the dialog stays. */
  onSubmit: () => Promise<unknown>;
  onClose: () => void;
  children?: React.ReactNode;
}

/** A question with an answer to send: fields or none, Cancel, and one button. Render it only while it is open. */
export function FormDialog({
  title,
  description,
  submitLabel,
  ready = true,
  check,
  errorId,
  destructive = false,
  disabledReason,
  failure,
  onSubmit,
  onClose,
  children,
}: FormDialogProps) {
  const { errorCopy } = useCopy();
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // A dialog opened from a form is still inside it for React.
    event.stopPropagation();
    if (sending || !ready || disabledReason) return;
    setError(null);
    if (check && !check(event.currentTarget)) return;
    setSending(true);
    try {
      await onSubmit();
      onClose();
    } catch (reason) {
      setError(errorCopy(reason, failure));
      setSending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent flat title={title} description={description}>
        <form noValidate={check !== undefined} onSubmit={submit} className="flex flex-col gap-4">
          {children}
          {error === null ? null : (
            <p id={errorId} role="alert" className="text-body-sm text-status-urgent-fg">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button flat onClick={onClose}>
              Cancel
            </Button>
            <Button
              flat
              variant={destructive ? "destructive" : "primary"}
              type="submit"
              loading={sending}
              inert={!ready}
              disabledReason={disabledReason}
            >
              {submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What a control says about itself while its value is refused. Spread it on the control. */
export type InvalidProps = { "aria-invalid"?: true; "aria-describedby"?: string };

export interface FieldProps {
  label: string;
  /** Why the value was refused, from fixed copy. Said under the control, and read out when it arrives. */
  error?: string | null;
  children: (id: string, invalid: InvalidProps) => React.ReactNode;
}

/** A label over its control, which takes the id. */
export function Field({ label, error, children }: FieldProps) {
  const id = React.useId();
  const errorId = `${id}-error`;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-body-sm font-semibold text-fg-primary">
        {label}
      </label>
      {children(id, error ? { "aria-invalid": true, "aria-describedby": errorId } : {})}
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  );
}

/** Why a value was refused, under its control, which names it in `aria-describedby`. */
export function FieldError({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <p id={id} role="alert" className="text-body-sm text-status-urgent-fg">
      {children}
    </p>
  );
}
