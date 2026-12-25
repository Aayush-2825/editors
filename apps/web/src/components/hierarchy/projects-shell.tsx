"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { MAX_PAGE_SIZE } from "@repo/shared";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { ErrorState } from "@/components/ui";
import { api } from "@/lib/api-client";
import { crumbHref, HIERARCHY_KEY } from "@/lib/hierarchy";
import { offers } from "@/lib/perm";
import { useStudioOnly } from "@/lib/use-studio-only";
import { useViewPreference } from "@/lib/use-view-preference";
import { HierarchyContext, type Place } from "./hierarchy-context";
import { ProjectsTree, treeId } from "./projects-tree";
import { useNodeActions } from "./use-node-actions";

export type HierarchyClientsPage = Awaited<ReturnType<typeof api.listHierarchyClients>>;

const CLIENTS = { label: "Clients", href: "/projects" };

/** Clients / Acme / Spring launch / Teaser. Without a client above it, a project is its name alone. */
function crumbsOf(place: Place | null) {
  if (place === null) return [];
  if ("title" in place) return [{ label: place.title }];
  const steps = place.path.map((step) => ({ label: step.name, href: crumbHref(step) }));
  return place.path[0]?.nodeType === "client" ? [CLIENTS, ...steps] : steps;
}

/**
 * The frame of every page below `/projects`: the tree at the left and the breadcrumb. It
 * stays while one moves between them, and so does what is open in the tree.
 *
 * A client or a guest gets none of it: nothing is asked for before it is known that the
 * person works here, and a client is sent to the portal.
 */
export function ProjectsShell({ children }: { children: React.ReactNode }) {
  const { workspace, isKnown, isStudio, hasFailed, retry } = useStudioOnly();

  const [place, showPlace] = React.useState<Place | null>(null);
  const [open, setOpen] = React.useState<ReadonlySet<string>>(new Set());
  const toggle = React.useCallback((id: string, expanded: boolean) => {
    setOpen((current) => {
      const next = new Set(current);
      if (expanded) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  // The tree opens down to the page. What the person opened or closed elsewhere stays.
  const setPlace = React.useCallback((next: Place) => {
    showPlace(next);
    if (!("path" in next) || next.path.length < 2) return;
    setOpen((current) => new Set([...current, ...next.path.slice(0, -1).map(treeId)]));
  }, []);

  const clients = useQuery({
    queryKey: [...HIERARCHY_KEY, "level", "clients"],
    queryFn: ({ signal }) => api.listHierarchyClients({ limit: MAX_PAGE_SIZE }, signal),
    enabled: isStudio,
  });
  const perm = workspace?._perm;
  const hasTree =
    offers(perm, "manage_projects") || clients.isError
      ? true
      : clients.data && (clients.data.clients.length > 0 || clients.data.unassigned !== null);
  const { prefs, isReady, save } = useViewPreference("tree", { enabled: isStudio });
  const { dialog, ...actions } = useNodeActions();

  if (isKnown && !isStudio) return null;
  return (
    <HierarchyContext.Provider value={{ perm, hasTree, actions, setPlace }}>
      <AppStudioFrame
        mode="tenant"
        workspaceName={workspace?.workspace.name ?? "Codec Studio"}
        workspaceStatus={workspace?.workspace.status}
        breadcrumbs={crumbsOf(place)}
        sidebar={
          hasTree && clients.data && isReady
            ? {
                title: "Projects",
                name: "the project tree",
                collapse: { collapsed: prefs.collapsed ?? false, onChange: (collapsed) => save({ collapsed }) },
                content: (
                  <ProjectsTree
                    clients={clients.data}
                    path={place && "path" in place ? place.path : []}
                    open={open}
                    onToggle={toggle}
                    actions={actions}
                  />
                ),
              }
            : undefined
        }
      >
        {isStudio ? children : null}
        {hasFailed ? <ErrorState flat message="Could not load the projects." onRetry={retry} /> : null}
        {dialog}
      </AppStudioFrame>
    </HierarchyContext.Provider>
  );
}
