"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceSession } from "@/components/providers";
import { api } from "@/lib/api-client";

/**
 * For a page of people who work here: a client is sent to the portal, and nothing should
 * be asked for before `isKnown`. The server refuses them all the same.
 */
export function useStudioOnly() {
  const router = useRouter();
  const session = useWorkspaceSession()?.currentWorkspace ?? undefined;
  const asked = useQuery({
    queryKey: ["workspace-current", "projects"],
    queryFn: () => api.getCurrentWorkspace(),
    enabled: session === undefined,
  });
  const workspace = session ?? asked.data;
  const isStudio = workspace?._perm === undefined || workspace._perm.actions.includes("view_studio");
  React.useEffect(() => {
    if (!isStudio) router.replace("/portal");
  }, [isStudio, router]);
  return { workspace, isKnown: workspace !== undefined || asked.isError, isStudio };
}
