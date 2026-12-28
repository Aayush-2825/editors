import * as React from "react";
import { mentionRanges, type Mention } from "@/lib/mentions";

/** The words of a comment with the people it names marked. */
export function MentionText({ text, mentions }: { text: string; mentions?: readonly Mention[] }) {
  if (!mentions?.length) return text;
  const parts: React.ReactNode[] = [];
  let end = 0;
  for (const { from, to } of mentionRanges(text, mentions)) {
    parts.push(
      text.slice(end, from),
      <span key={from} data-mention="" className="font-semibold text-fg-strong">
        {text.slice(from, to)}
      </span>,
    );
    end = to;
  }
  parts.push(text.slice(end));
  return <>{parts}</>;
}
