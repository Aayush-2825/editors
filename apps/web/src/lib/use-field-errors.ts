"use client";

import * as React from "react";

const EMAIL = /^[^@\s]+@[^@\s]+$/;

/** Why this cannot be an email address, or null. The server has the last word. */
export const emailProblem = (value: string) =>
  EMAIL.test(value.trim()) ? null : "Enter an email address, like name@example.com.";

/** What can take the focus in a control that was refused, or in a group of them. */
const REFUSED = '[aria-invalid="true"], [data-refused] input, [data-refused] button';

/**
 * Says what is missing when somebody tries to send, and not before; what is put
 * right stops being said at once. `problems` has each field's reason in fixed
 * copy, or null. `check` is true when there is none; otherwise the first field
 * that was refused takes the focus. The form is `noValidate`, so that the
 * browser does not answer first, in its own words.
 */
export function useFieldErrors<K extends string>(problems: Record<K, string | null>) {
  const [tries, setTries] = React.useState(0);
  const form = React.useRef<HTMLFormElement | null>(null);

  React.useEffect(() => {
    if (tries === 0) return;
    const field = form.current?.querySelector<HTMLElement>(REFUSED);
    // A closed section cannot hold the focus, or show what is wrong in it.
    field?.closest("details")?.setAttribute("open", "");
    field?.focus();
  }, [tries]);

  return {
    errors: (tries > 0 ? problems : {}) as Partial<Record<K, string | null>>,
    check: (sent: HTMLFormElement) => {
      if (Object.values(problems).every((problem) => problem === null)) return true;
      form.current = sent;
      setTries((count) => count + 1);
      return false;
    },
    /** Another form is on the screen now. */
    reset: () => setTries(0),
  };
}
