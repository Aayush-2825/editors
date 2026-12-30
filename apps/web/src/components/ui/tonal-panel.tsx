"use client";

import * as React from "react";
import { cn } from "@/lib/cn";

const Inside = React.createContext(false);

export interface TonalPanelProps extends React.HTMLAttributes<HTMLDivElement> {
  /** `surface` on the page; `object` for an item standing on a panel region, a rail or a board. */
  tone?: "surface" | "object";
  /** The chosen object: a 2px accent edge, drawn over its content so that nothing moves. */
  selected?: boolean;
}

/**
 * The one box there is (DESIGN_SYSTEM 12.8): a tonal fill and a hairline, no shadow. It never
 * holds another. Lint sees a panel written inside a panel; this sees one that another file
 * brought in, and says so to `console.error`, which the render tests fail on.
 */
export const TonalPanel = React.forwardRef<HTMLDivElement, TonalPanelProps>(function TonalPanel(
  { tone = "surface", selected = false, className, children, ...rest },
  ref,
) {
  const nested = React.useContext(Inside);
  React.useEffect(() => {
    if (nested) console.error("A TonalPanel stands inside a TonalPanel: containers are one level deep (DESIGN_SYSTEM 12.8).");
  }, [nested]);
  return (
    <Inside.Provider value={true}>
      <div
        {...rest}
        ref={ref}
        data-tonal-panel=""
        className={cn(
          "relative border border-subtle",
          tone === "surface" ? "rounded-panel bg-surface" : "rounded-control bg-object",
          selected &&
            "border-accent-text after:pointer-events-none after:absolute after:inset-0 after:rounded-panel after:border after:border-accent-text",
          className,
        )}
      >
        {children}
      </div>
    </Inside.Provider>
  );
});
