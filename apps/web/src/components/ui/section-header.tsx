import * as React from "react";
import Link from "next/link";
import { Button } from "./button";

export type SectionAction = { label: string } & (
  | { href: string; onClick?: never }
  | { onClick: () => void; href?: never; /** From the fixed copy map. */ disabledReason?: string }
);

export interface SectionHeaderProps {
  title: string;
  count?: number;
  /** A `CodecIcon` before the title. */
  icon?: React.ReactNode;
  /** At most one, in words. */
  action?: SectionAction;
  level?: 2 | 3;
  /** One icon button at the end, such as the one that closes a panel. */
  trailing?: React.ReactNode;
  /** The heading's id, for `aria-labelledby` on the section. */
  id?: string;
}

/** The title of a flat section: words, a count, one action. A link is text, a command a secondary button. */
export function SectionHeader({ title, count, icon, action, trailing, level = 2, id }: SectionHeaderProps) {
  const Heading = level === 3 ? "h3" : "h2";
  return (
    <div className="group/ic flex min-h-control-flat items-center justify-between gap-4">
      <div className="flex min-w-0 items-baseline gap-2">
        {icon ? <span className="shrink-0 self-center">{icon}</span> : null}
        <Heading id={id} className="truncate text-section text-fg-strong">
          {title}
        </Heading>
        {count === undefined ? null : (
          <span className="text-body-sm text-fg-muted tabular-nums">{count}</span>
        )}
      </div>
      {action?.href !== undefined ? (
        <Link
          href={action.href}
          className="inline-flex shrink-0 items-center text-body-sm font-semibold text-fg-secondary hover:text-fg-strong pointer-coarse:min-h-11"
        >
          {action.label}
        </Link>
      ) : action ? (
        <Button flat size="sm" onClick={action.onClick} disabledReason={action.disabledReason}>
          {action.label}
        </Button>
      ) : null}
      {trailing}
    </div>
  );
}
