"use client";

import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useLens } from "@/lib/use-view-preference";

const LAYOUT = parseAsStringLiteral(["grid", "list"]);

/**
 * Grid or List of the clients, or of what is in one of them. They have no pictures, so List,
 * which says more, is what one gets without a choice. The two are remembered apart, so a link
 * from one to the other says nothing of it.
 */
export function useLayoutMode(scope: "clients" | "containers") {
  const [layout, setLayout] = useQueryState("layout", LAYOUT);
  return useLens(scope, layout, (next) => void setLayout(next), "list");
}
