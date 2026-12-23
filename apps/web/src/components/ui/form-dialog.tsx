"use client";

import * as React from "react";
import { useCopy } from "@/lib/use-copy";
import { Button } from "./button";
import { Dialog, DialogContent } from "./dialog";

export interface FormDialogProps {
  title: string;
  description?: string;
  submitLabel: string;
  /** False while something needed is missing. */
  ready?: boolean;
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

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    // A dialog opened from a form is still inside it for React.
    event.stopPropagation();
    if (sending || !ready || disabledReason) return;
    setSending(true);
    setError(null);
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
        <form onSubmit={submit} className="flex flex-col gap-4">
          {children}
          {error === null ? null : (
            <p role="alert" className="text-body-sm text-status-urgent-fg">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button flat variant="ghost" onClick={onClose}>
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

/** A label over its control, which takes the id. */
export function Field({ label, children }: { label: string; children: (id: string) => React.ReactNode }) {
  const id = React.useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-body-sm font-semibold text-fg-primary">
        {label}
      </label>
      {children(id)}
    </div>
  );
}
