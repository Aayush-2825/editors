"use client";

import * as React from "react";
import { Button, type ButtonProps } from "./button";

/** The confirm window from DESIGN_SYSTEM 5. */
export const CONFIRM_WINDOW_MS = 4000;

export interface ConfirmButtonProps
  extends Omit<ButtonProps, "onClick" | "children" | "aria-label"> {
  /** Idle label, for example "Approve". */
  label: React.ReactNode;
  /** Armed label, for example "Confirm approval". Plain text: it is announced. */
  confirmLabel: string;
  onConfirm: () => void | Promise<void>;
  windowMs?: number;
}

/**
 * First press arms the button for four seconds and announces the confirm
 * wording. Second press inside the window confirms. Escape, blur or the
 * timeout revert to the idle label without acting.
 */
export function ConfirmButton({
  label,
  confirmLabel,
  onConfirm,
  windowMs = CONFIRM_WINDOW_MS,
  variant,
  disabledReason,
  loading,
  onBlur,
  onKeyDown,
  ...rest
}: ConfirmButtonProps) {
  const [armed, setArmed] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = React.useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const disarm = React.useCallback(() => {
    clear();
    setArmed(false);
  }, [clear]);

  React.useEffect(() => clear, [clear]);

  const press = () => {
    if (!armed) {
      setArmed(true);
      clear();
      timer.current = setTimeout(() => setArmed(false), windowMs);
      return;
    }
    disarm();
    void onConfirm();
  };

  return (
    <>
      <Button
        {...rest}
        variant={variant ?? "primary"}
        loading={loading}
        disabledReason={disabledReason}
        onClick={press}
        onBlur={(event) => {
          disarm();
          onBlur?.(event);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key === "Escape" && armed) {
            event.stopPropagation();
            disarm();
          }
        }}
        data-armed={armed || undefined}
      >
        {armed ? confirmLabel : label}
      </Button>
      <span className="sr-only" role="status" aria-live="polite">
        {armed ? `${confirmLabel}. Press again within ${Math.round(windowMs / 1000)} seconds to confirm.` : ""}
      </span>
    </>
  );
}
