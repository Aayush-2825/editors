"use client";

import { CodecIcon } from "@/components/icons/codec-icons";
import { cn } from "@/lib/cn";
import { IconButton } from "./icon-button";

export type ViewMode = "grid" | "list";

export interface ViewToggleProps {
  value: ViewMode;
  onChange: (value: ViewMode) => void;
}

const VIEWS = [
  { value: "grid", label: "Grid", icon: "view-grid" },
  { value: "list", label: "List", icon: "view-list" },
] as const;

/** Grid or List, in one edge. The active one has a fill and a 2px line under it. */
export function ViewToggle({ value, onChange }: ViewToggleProps) {
  return (
    <div role="group" aria-label="View" className="flex items-center">
      {VIEWS.map(({ value: view, label, icon }) => {
        const active = view === value;
        return (
          <IconButton
            key={view}
            label={label}
            icon={<CodecIcon name={icon} />}
            aria-pressed={active}
            onClick={() => {
              if (!active) onChange(view);
            }}
            className={cn(
              "border border-frame last:-ml-px focus-visible:z-10",
              active
                ? "bg-selected text-fg-strong hover:bg-selected after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-accent-text"
                : "bg-inset hover:bg-selected",
            )}
          />
        );
      })}
    </div>
  );
}
