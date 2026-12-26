"use client";

import { LayoutGridIcon, ListIcon } from "lucide-react";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { IconButton } from "./icon-button";

export type ViewMode = "grid" | "list";

export interface ViewToggleProps {
  value: ViewMode;
  onChange: (value: ViewMode) => void;
}

const VIEWS = [
  { value: "grid", label: "Grid", Icon: LayoutGridIcon },
  { value: "list", label: "List", Icon: ListIcon },
] as const;

/** Grid or List. The active one has a fill and a 2px line under it. */
export function ViewToggle({ value, onChange }: ViewToggleProps) {
  return (
    <div role="group" aria-label="View" className="flex items-center gap-1">
      {VIEWS.map(({ value: view, label, Icon }) => {
        const active = view === value;
        return (
          <IconButton
            key={view}
            label={label}
            icon={<Icon strokeWidth={ICON_STROKE} />}
            aria-pressed={active}
            onClick={() => {
              if (!active) onChange(view);
            }}
            className={
              active
                ? "bg-selected text-fg-strong hover:bg-selected after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-accent-text"
                : undefined
            }
          />
        );
      })}
    </div>
  );
}
