import * as React from "react";
import { cn } from "@/lib/cn";
import { SectionHeader, type SectionHeaderProps } from "./section-header";

type DropHandlers = Pick<React.HTMLAttributes<HTMLElement>, "onDragOver" | "onDragLeave" | "onDrop">;

export interface SectionProps extends Omit<SectionHeaderProps, "id">, DropHandlers {
  /** 48px of space with one hairline in it, above. The first section of its parent has neither. */
  divided?: boolean;
  /** What is held above it now would be taken. */
  isDropTarget?: boolean;
  /** On the section itself, for a link to it: a wrapper would make it a first child and lose its divider. */
  id?: string;
  children: React.ReactNode;
}

/** A part of a page: its header, then its content. The page gutter is its edge. */
export function Section({
  divided = false,
  isDropTarget = false,
  id,
  onDragOver,
  onDragLeave,
  onDrop,
  children,
  ...header
}: SectionProps) {
  const headingId = React.useId();
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        "flex min-w-0 flex-col gap-3",
        divided && "mt-6 border-t border-subtle pt-6 first:mt-0 first:border-t-0 first:pt-0",
        // An outline moves nothing.
        isDropTarget && "outline-2 outline-offset-4 outline-focus",
      )}
    >
      <SectionHeader {...header} id={headingId} />
      {children}
    </section>
  );
}
