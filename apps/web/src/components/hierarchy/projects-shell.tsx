"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import type { HierarchyCrumb } from "@repo/shared";
import { useWorkspaceSession } from "@/components/providers";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { api, type Perm } from "@/lib/api-client";
import { crumbHref } from "@/lib/hierarchy";

/** Where the page is: from the client down to it, or only its own name. */
export type Place = { path: readonly HierarchyCrumb[] } | { title: string };

interface ProjectsContextValue {
  /** What this person may do in the workspace; undefined when it could not be read. */
  perm: Perm | undefined;
  setPlace: (place: Place) => void;
}

const ProjectsContext = React.createContext<ProjectsContextValue>({ perm: undefined, setPlace: () => {} });

export const useWorkspacePerm = () => React.useContext(ProjectsContext).perm;

/** Tells the frame where the page is. Undefined while it is not known, which leaves the last place. */
export function usePlace(place: Place | undefined) {
  const { setPlace } = React.useContext(ProjectsContext);
  React.useEffect(() => {
    if (place) setPlace(place);
  }, [place, setPlace]);
}

const CLIENTS = { label: "Clients", href: "/projects" };

/** Clients / Acme / Spring launch / Teaser. Without a client above it, a project is its name alone. */
export function crumbsOf(place: Place | null) {
  if (place === null) return [];
  if ("title" in place) return [{ label: place.title }];
  const steps = place.path.map((step) => ({ label: step.name, href: crumbHref(step) }));
  return place.path[0]?.nodeType === "client" ? [CLIENTS, ...steps] : steps;
}

/**
 * The frame of every page below `/projects`. It stays while one moves between them.
 * A client or a guest gets none of them: nothing is asked for before it is known that
 * the person works here, and a client is sent to the portal.
 */
export function ProjectsShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const session = useWorkspaceSession()?.currentWorkspace ?? undefined;
  const asked = useQuery({
    queryKey: ["workspace-current", "projects"],
    queryFn: () => api.getCurrentWorkspace(),
    enabled: session === undefined,
  });
  const workspace = session ?? asked.data;
  const known = workspace !== undefined || asked.isError;
  const isStudio = workspace?._perm === undefined || workspace._perm.actions.includes("view_studio");
  React.useEffect(() => {
    if (!isStudio) router.replace("/portal");
  }, [isStudio, router]);

  const [place, setPlace] = React.useState<Place | null>(null);
  const perm = workspace?._perm;
  const value = React.useMemo(() => ({ perm, setPlace }), [perm]);

  if (!isStudio) return null;
  return (
    <ProjectsContext.Provider value={value}>
      <AppStudioFrame
        mode="tenant"
        workspaceName={workspace?.workspace.name ?? "Codec Studio"}
        workspaceStatus={workspace?.workspace.status}
        breadcrumbs={crumbsOf(place)}
      >
        {known ? children : null}
      </AppStudioFrame>
    </ProjectsContext.Provider>
  );
}
