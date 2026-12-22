"use client";

import * as React from "react";
import { Button, Dialog, DialogContent, Input, Label } from "@/components/ui";
import { errorCopy } from "@/lib/reason-copy";

export interface NameDialogProps {
  title: string;
  /** Of the field. */
  label: string;
  initial?: string;
  submitLabel: string;
  maxLength: number;
  /** Rejects with what went wrong, which is shown here; the dialog stays. */
  onSubmit: (name: string) => Promise<unknown>;
  onClose: () => void;
}

/** One name: a new folder, or another name for something. Render it only while it is open. */
export function NameDialog({ title, label, initial = "", submitLabel, maxLength, onSubmit, onClose }: NameDialogProps) {
  const id = React.useId();
  const [name, setName] = React.useState(initial);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const next = name.trim();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || next === "") return;
    if (next === initial) return onClose();
    setSaving(true);
    setError(null);
    try {
      await onSubmit(next);
      onClose();
    } catch (failure) {
      setError(errorCopy(failure));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent flat title={title}>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <Label htmlFor={id}>{label}</Label>
            <Input
              flat
              id={id}
              value={name}
              maxLength={maxLength}
              required
              autoComplete="off"
              aria-invalid={error !== null || undefined}
              aria-describedby={error === null ? undefined : `${id}-error`}
              onChange={(event) => setName(event.target.value)}
            />
            {error === null ? null : (
              <p id={`${id}-error`} role="alert" className="text-body-sm text-status-urgent-fg">
                {error}
              </p>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <Button flat variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button flat variant="primary" type="submit" loading={saving} inert={next === ""}>
              {submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
