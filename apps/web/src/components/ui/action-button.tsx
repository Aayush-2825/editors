"use client";

import * as React from "react";
import type { Perm } from "@/lib/api-client";
import { useCopy } from "@/lib/use-copy";
import { Button, type ButtonProps } from "./button";
import { ConfirmButton } from "./confirm-button";

export interface ActionButtonProps extends Omit<ButtonProps, "onClick" | "children" | "disabledReason"> {
  /** The action in `_perm` this control performs. */
  action: string;
  perm: Perm | undefined;
  onPress: () => void | Promise<void>;
  /** With it, the press needs confirming. */
  confirmLabel?: string;
  children: React.ReactNode;
}

/**
 * A control decided by the server's `_perm` (§11.2): allowed renders enabled,
 * a state or read-only denial renders disabled with fixed copy, and anything
 * else (the role may never do it) renders nothing.
 */
export function ActionButton({ action, perm, onPress, confirmLabel, children, ...rest }: ActionButtonProps) {
  const { disabledCopy } = useCopy();
  const allowed = perm?.actions.includes(action);
  const reason = perm?.denied?.[action];
  const shown = reason === "state" || reason === "read_only";
  if (!allowed && !shown) return null;
  if (allowed && confirmLabel) {
    return (
      <ConfirmButton
        variant="secondary"
        {...rest}
        label={children}
        confirmLabel={confirmLabel}
        onConfirm={onPress}
      />
    );
  }
  return (
    <Button
      {...rest}
      disabledReason={allowed ? undefined : disabledCopy(action, reason!)}
      onClick={() => void onPress()}
    >
      {children}
    </Button>
  );
}
