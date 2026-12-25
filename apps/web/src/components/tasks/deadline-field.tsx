"use client";

import * as React from "react";
import { Input } from "@/components/ui";
import type { WorkspaceTaskRow } from "@/lib/api-client";
import { endOfDay } from "@/lib/hierarchy";
import type { TaskPatch } from "./use-tasks";

const FIRST_DAY = "1900-01-01";
const LAST_DAY = "2100-12-31";
const isDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= FIRST_DAY && day <= LAST_DAY;

export interface DeadlineFieldProps {
  task: WorkspaceTaskRow;
  /** Resolves once the task has been read again, whether it was changed or refused. */
  onSave: (patch: TaskPatch) => Promise<void>;
}

/**
 * The deadline, saved when the field is left or Enter is pressed. A date field has a value
 * after each key, such as the year 0002 on the way to 2027, so typing itself saves nothing.
 */
export function DeadlineField({ task, onSave }: DeadlineFieldProps) {
  const saved = task.dueAt?.slice(0, 10) ?? "";
  /** What is being typed; null shows what is saved. */
  const [draft, setDraft] = React.useState<string | null>(null);
  const basis = `${task.id} ${saved}`;
  const [seen, setSeen] = React.useState(basis);
  /** On its way to the server, and of which task: what the field is compared with until it is answered. */
  const sending = React.useRef<{ taskId: string; day: string } | null>(null);

  if (seen !== basis) {
    setSeen(basis);
    setDraft(null);
  }

  const commit = async (input: HTMLInputElement) => {
    const day = input.value;
    // With a part missing the value is empty too: only `badInput` tells it from a field that was cleared.
    if (input.validity.badInput || (day !== "" && !isDay(day))) {
      // By hand as well: React sees no change when the value was empty before, and would leave the parts there.
      input.value = saved;
      setDraft(null);
      return;
    }
    // Left alone, it shows what is saved, which someone else may have changed meanwhile.
    if (draft === null) return;
    const latest = sending.current?.taskId === task.id ? sending.current.day : saved;
    if (day === latest) return;
    const sent = { taskId: task.id, day };
    sending.current = sent;
    await onSave({ dueAt: endOfDay(day) });
    if (sending.current === sent) sending.current = null;
    // Saved, it is the task's own by now; refused, the field goes back to what is.
    setDraft((now) => (now === day ? null : now));
  };

  return (
    <Input
      flat
      type="date"
      aria-label="Deadline"
      min={FIRST_DAY}
      max={LAST_DAY}
      value={draft ?? saved}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => void commit(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === "Enter") void commit(event.currentTarget);
      }}
    />
  );
}
