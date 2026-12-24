"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/toast";
import { errorCopy } from "@/lib/reason-copy";
import { useIntent } from "@/lib/use-intent";

/** Everything the console has read. */
export const PLATFORM = ["platform"] as const;

/**
 * One money or status command: sent once however often it is pressed, said when it is
 * done or why not, and everything read again either way.
 */
export function useCommand() {
  const client = useQueryClient();
  const { push } = useToast();
  const intent = useIntent();
  const [busy, setBusy] = React.useState(false);
  const run = React.useCallback(
    async <B>(body: B, send: (body: B, key: string) => Promise<unknown>, done: string) => {
      setBusy(true);
      let isDone = false;
      try {
        await intent(body, send);
        isDone = true;
        push({ message: done, tone: "success" });
      } catch (error) {
        push({ message: errorCopy(error, "That could not be done. Try again."), tone: "urgent" });
      }
      await client.invalidateQueries({ queryKey: PLATFORM });
      setBusy(false);
      return isDone;
    },
    [client, intent, push],
  );
  return { run, busy };
}
