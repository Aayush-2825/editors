"use client";

import * as React from "react";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import type { ViewMode } from "@/components/ui";

const MODES = ["grid", "list"] as const satisfies readonly ViewMode[];

/**
 * Grid or List of clients, folders and projects, in the address. They have no pictures,
 * so List, which says more, is what one gets without a choice. `carry` takes a choice
 * along to the next level.
 */
export function useLayoutMode() {
  const [mode, setMode] = useQueryState("layout", parseAsStringLiteral(MODES).withDefault("list"));
  const carry = React.useCallback((href: string) => (mode === "list" ? href : `${href}?layout=${mode}`), [mode]);
  return { mode, setMode: (next: ViewMode) => void setMode(next), carry };
}
