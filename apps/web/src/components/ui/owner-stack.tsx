"use client";

import * as React from "react";
import { cn } from "@/lib/cn";
import { roleLabel } from "@/lib/role-label";
import { AVATAR_STACK_MAX, initialsOf } from "./avatar";
import { Tooltip } from "./tooltip";

export interface OwnerStackProps {
  /** Name and role only: the answers of the API hold no email, and none is shown. */
  owners: readonly { name: string; role: string }[];
  /** Owners that this person may not be told the names of. */
  othersCount?: number;
  /** The folder that the owners are inherited from. */
  from?: string;
  /** Makes it a button, for someone who may change the owners. */
  onPress?: () => void;
}

/**
 * Who has a file or a folder: 18px circles, with names and roles on hover and
 * focus. One initial each, because two do not fit in 18px at the smallest text
 * size of 12px. It is a tab stop of its own, so it stands beside the link of a row
 * or an item and never inside it.
 */
export function OwnerStack({ owners, othersCount = 0, from, onPress }: OwnerStackProps) {
  if (owners.length === 0 && othersCount === 0) return null;
  const shown = owners.slice(0, AVATAR_STACK_MAX);
  const more = owners.length - shown.length + othersCount;
  const names = [
    ...owners.map((owner) => `${owner.name}, ${roleLabel(owner.role)}`),
    ...(othersCount > 0 ? [`${othersCount} ${othersCount === 1 ? "other" : "others"}`] : []),
    ...(from === undefined ? [] : [`from ${from}`]),
  ].join("; ");
  const className = "inline-flex shrink-0 items-center gap-1 rounded-control";
  const content = (
    <>
      {shown.map((owner, index) => (
        <span
          key={index}
          aria-hidden="true"
          className="inline-flex size-4.5 items-center justify-center rounded-full bg-selected text-caption text-fg-primary"
        >
          {initialsOf(owner.name).slice(0, 1)}
        </span>
      ))}
      {more > 0 ? (
        <span aria-hidden="true" className="text-caption text-fg-secondary tabular-nums">{`+${more}`}</span>
      ) : null}
    </>
  );
  return (
    <Tooltip content={names}>
      {onPress ? (
        <button
          type="button"
          aria-label={`Change owners: ${names}`}
          onClick={onPress}
          className={cn(
            className,
            "min-h-control-flat justify-center px-1 hover:bg-raised pointer-coarse:min-h-11 pointer-coarse:min-w-11",
          )}
        >
          {content}
        </button>
      ) : (
        <span role="img" aria-label={names} tabIndex={0} className={className}>
          {content}
        </span>
      )}
    </Tooltip>
  );
}
