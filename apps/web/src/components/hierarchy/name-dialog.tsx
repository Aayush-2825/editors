"use client";

import * as React from "react";
import { Field, FormDialog, Input } from "@/components/ui";

export interface NameDialogProps {
  title: string;
  /** Of the field. */
  label: string;
  initial?: string;
  submitLabel: string;
  maxLength: number;
  onSubmit: (name: string) => Promise<unknown>;
  onClose: () => void;
}

/** One name: a new folder, or another name for something. */
export function NameDialog({ title, label, initial = "", submitLabel, maxLength, onSubmit, onClose }: NameDialogProps) {
  const [name, setName] = React.useState(initial);
  const next = name.trim();
  return (
    <FormDialog
      title={title}
      submitLabel={submitLabel}
      ready={next !== ""}
      onClose={onClose}
      onSubmit={async () => {
        if (next !== initial) await onSubmit(next);
      }}
    >
      <Field label={label}>
        {(id) => (
          <Input
            flat
            id={id}
            value={name}
            maxLength={maxLength}
            required
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
    </FormDialog>
  );
}
