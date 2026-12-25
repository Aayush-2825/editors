"use client";

import * as React from "react";
import { Field, FormDialog, Textarea } from "@/components/ui";

/** Why a delivered task is worked on again. The answer is kept in the audit log. */
export function ReopenDialog({ title, onReopen, onClose }: { title: string; onReopen: (reason: string) => void; onClose: () => void }) {
  const [reason, setReason] = React.useState("");
  return (
    <FormDialog
      title={`Reopen ${title}`}
      description="Its videos are no longer marked as delivered."
      submitLabel="Reopen task"
      ready={reason.trim() !== ""}
      onClose={onClose}
      // The board says how it went, as for any other move.
      onSubmit={async () => onReopen(reason.trim())}
    >
      <Field label="Reason">
        {(id) => <Textarea id={id} rows={3} maxLength={500} required value={reason} onChange={(event) => setReason(event.target.value)} />}
      </Field>
    </FormDialog>
  );
}
