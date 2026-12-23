"use client";

import * as React from "react";
import type { HierarchyCrumb } from "@repo/shared";
import type { Perm } from "@/lib/api-client";
import type { NodeActions } from "./use-node-actions";

/** Where the page is: from the client down to it, or only its own name. */
export type Place = { path: readonly HierarchyCrumb[] } | { title: string };

export interface HierarchyContextValue {
  /** What this person may do in the workspace; undefined when it could not be read. */
  perm: Perm | undefined;
  /** False for someone with nothing in the tree who cannot fill it; undefined until known. */
  hasTree: boolean | undefined;
  /** The menu and the drag of a folder or a project, the same in the tree and on the page. */
  actions: NodeActions;
  setPlace: (place: Place) => void;
}

export const HierarchyContext = React.createContext<HierarchyContextValue | null>(null);

export function useHierarchy(): HierarchyContextValue {
  const value = React.useContext(HierarchyContext);
  if (!value) throw new Error("useHierarchy needs ProjectsShell above it.");
  return value;
}

/** Tells the frame where the page is. Undefined while it is not known, which leaves the last place. */
export function usePlace(place: Place | undefined) {
  const { setPlace } = useHierarchy();
  React.useEffect(() => {
    if (place) setPlace(place);
  }, [place, setPlace]);
}
