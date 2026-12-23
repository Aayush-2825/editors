"use client";

import * as React from "react";
import { ApiClientError } from "@/lib/api-client";

/** The server may have done it, or be doing it: only the same key asks about the same thing. */
const isUnsettled = (error: unknown) =>
  !(error instanceof ApiClientError) || error.status >= 500 || error.code === "IDEMPOTENCY_IN_PROGRESS";

/**
 * Sends something once, however often the person presses: a retry after a lost answer
 * carries the same `Idempotency-Key`, and another body, or the next intent after an
 * answer, a new one.
 */
export function useIntent() {
  const open = React.useRef<{ body: string; key: string } | null>(null);
  return React.useCallback(async <B, R>(body: B, send: (body: B, key: string) => Promise<R>): Promise<R> => {
    const text = JSON.stringify(body);
    if (open.current?.body !== text) open.current = { body: text, key: crypto.randomUUID() };
    try {
      const result = await send(body, open.current.key);
      open.current = null;
      return result;
    } catch (error) {
      if (!isUnsettled(error)) open.current = null;
      throw error;
    }
  }, []);
}
