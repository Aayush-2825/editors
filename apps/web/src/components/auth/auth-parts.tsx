"use client";

import * as React from "react";
import { STATUS_DOT, STATUS_TINT, type StatusName } from "@/components/ui/status";
import { FieldError } from "@/components/ui/form-dialog";
import { cn } from "@/lib/cn";

/** Links inside auth copy and footers. */
export const authLink = "font-semibold text-fg-primary underline underline-offset-4 hover:text-fg-strong";

/** Full-width action with a 44px hit area on touch. */
export const authAction = "w-full pointer-coarse:min-h-11";

export interface AuthNoticeProps {
  tone: StatusName;
  title: string;
  children: React.ReactNode;
  className?: string;
}

/** A tinted state block: dot, title and text, so colour is never the only signal. */
export function AuthNotice({ tone, title, children, className }: AuthNoticeProps) {
  return (
    <div className={cn("flex items-start gap-3 rounded-tile p-3", STATUS_TINT[tone], className)}>
      <span aria-hidden="true" className={cn("mt-1.5 size-2 shrink-0 rounded-full", STATUS_DOT[tone])} />
      <div className="flex min-w-0 flex-col gap-1 text-body-sm break-words">
        <p className="font-semibold">{title}</p>
        <div className="text-fg-primary">{children}</div>
      </div>
    </div>
  );
}

/** What an auth field says about itself: its hint, and why it was refused. `AuthFieldError` has the words. */
export const authFieldProps = (id: string, error?: string | null, hintId?: string) => ({
  "aria-invalid": error ? (true as const) : undefined,
  "aria-describedby": [error ? `${id}-error` : null, hintId].filter(Boolean).join(" ") || undefined,
});

/** Why a value was refused, under the field with this id. */
export function AuthFieldError({ id, error }: { id: string; error?: string | null }) {
  return error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null;
}

/**
 * The form's error, in a polite live region that is mounted before the words
 * arrive. A new error takes focus, unless the page sends it to a field instead.
 * `message` is always fixed web copy, never server text.
 */
export function AuthError({
  title,
  message,
  id,
  autoFocus = true,
}: {
  title: string;
  message: string | null;
  id?: string;
  autoFocus?: boolean;
}) {
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (message && autoFocus) ref.current?.focus();
  }, [message, autoFocus]);

  return (
    <div ref={ref} id={id} tabIndex={-1} aria-live="polite" className={cn("rounded-tile", !message && "sr-only")}>
      {message ? (
        <AuthNotice tone="urgent" title={title}>
          {message}
        </AuthNotice>
      ) : null}
    </div>
  );
}
