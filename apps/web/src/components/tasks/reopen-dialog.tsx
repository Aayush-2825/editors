"use client";

import * as React from "react";
import { Field, FormDialog, Textarea, useToast } from "@/components/ui";
import { CopyError } from "@/lib/reason-copy";

export interface ReopenDialogProps {
  title: string;
  /** The column it goes back to. */
  to: string;
  /** True while the server has been asked and has not answered. */
  isMoving: boolean;
  /** Resolves to why it could not be done, or to null. */
  onReopen: (reason: string) => Promise<string | null>;
  onClose: () => void;
}

/** Why a delivered task is worked on again. The answer is kept in the audit log, and here until the server has it. */
export function ReopenDialog({ title, to, isMoving, onReopen, onClose }: ReopenDialogProps) {
  const { push } = useToast();
  const [reason, setReason] = React.useState("");
  const isOpen = React.useRef(false);
  React.useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  const submit = async () => {
    const refusal = await onReopen(reason.trim());
    if (refusal === null) return;
    // Closed before the answer came: there is nowhere else to say it.
    if (!isOpen.current) push({ message: refusal, tone: "urgent" });
    throw new CopyError(refusal);
  };

  return (
    <FormDialog
      title={`Reopen ${title}`}
      description="Its videos are no longer marked as delivered."
      submitLabel="Reopen task"
      ready={reason.trim() !== ""}
      onClose={onClose}
      onSubmit={submit}
    >
      <Field label="Reason">
        {(id) => <Textarea id={id} rows={3} maxLength={500} required value={reason} onChange={(event) => setReason(event.target.value)} />}
      </Field>
      <p role="status" className="sr-only">
        {isMoving ? `Moving ${title} to ${to}.` : null}
      </p>
    </FormDialog>
  );
}
