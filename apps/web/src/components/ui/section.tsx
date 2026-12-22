import * as React from "react";
import { cn } from "@/lib/cn";
import { SectionHeader, type SectionHeaderProps } from "./section-header";

export interface SectionProps extends Omit<SectionHeaderProps, "id"> {
  /** 48px of space with one hairline in it, above. The first section of its parent has neither. */
  divided?: boolean;
  children: React.ReactNode;
}

/** A part of a page: its header, then its content. The page gutter is its edge. */
export function Section({ divided = false, children, ...header }: SectionProps) {
  const headingId = React.useId();
  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        "flex min-w-0 flex-col gap-3",
        divided && "mt-6 border-t border-subtle pt-6 first:mt-0 first:border-t-0 first:pt-0",
      )}
    >
      <SectionHeader {...header} id={headingId} />
      {children}
    </section>
  );
}
