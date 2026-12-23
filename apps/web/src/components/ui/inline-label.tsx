import * as React from "react";
import { Initial } from "./initial";

export interface InlineLabelProps {
  /** The name of the field: read out, not shown. */
  label: string;
  text: string;
  /** The text is a person's name: its initial stands before it. */
  person?: boolean;
  /** A lucide icon with `strokeWidth={ICON_STROKE}`, for what is not a person. */
  icon?: React.ReactNode;
}

/** What `InlineSelect` shows, for someone who cannot change it: no caret, no edge, no tab stop. */
export function InlineLabel({ label, text, person = false, icon }: InlineLabelProps) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 text-body-sm text-fg-secondary">
      <span className="sr-only">{label}: </span>
      {person ? <Initial name={text} /> : null}
      {icon ? (
        <span aria-hidden="true" className="shrink-0 [&>svg]:size-3.5">
          {icon}
        </span>
      ) : null}
      <span className="truncate">{text}</span>
    </span>
  );
}
