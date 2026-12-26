"use client";

import * as React from "react";
import { toast as sonner } from "@repo/ui";
import { cn } from "@/lib/cn";
import { STATUS_DOT, type StatusName } from "./status";

export interface ToastInput {
  /** Fixed copy, never a raw server message. */
  message: string;
  tone?: Extract<StatusName, "success" | "urgent" | "info" | "neutral" | "attention">;
}

interface ToastItem extends ToastInput {
  id: number;
}

interface ToastContextValue {
  push: (toast: ToastInput) => void;
}

const ToastContext = React.createContext<ToastContextValue | null>(null);

export const TOAST_LIFETIME_MS = 6000;

const FALLBACK: ToastContextValue = {
  push: ({ message, tone }) => {
    // No provider (tests, isolated renders): keep the message reachable.
    if (tone === "urgent") sonner.error(message);
    else if (tone === "info") sonner.info(message);
    else sonner.success(message);
  },
};

export function useToast(): ToastContextValue {
  return React.useContext(ToastContext) ?? FALLBACK;
}

/** Messages land in a polite live region so screen readers hear them without being interrupted. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const nextId = React.useRef(1);

  const push = React.useCallback((toast: ToastInput) => {
    const id = nextId.current++;
    setItems((current) => [...current, { id, ...toast }]);
    setTimeout(() => setItems((current) => current.filter((t) => t.id !== id)), TOAST_LIFETIME_MS);
  }, []);

  const value = React.useMemo(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed right-4 bottom-4 z-60 flex w-80 max-w-11/12 flex-col gap-2"
      >
        {items.map((item) => (
          <div
            key={item.id}
            className={cn(
              "pointer-events-auto flex items-start gap-3 rounded-control border border-control layer-floating px-4 py-3",
              "text-body-sm text-fg-primary",
            )}
          >
            <span
              aria-hidden="true"
              className={cn("mt-1.5 size-2 shrink-0 rounded-full", STATUS_DOT[item.tone ?? "neutral"])}
            />
            <span>{item.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
