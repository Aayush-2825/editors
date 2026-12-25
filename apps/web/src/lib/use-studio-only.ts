"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspaceSession } from "@/components/providers";
import { api } from "@/lib/api-client";

/**
 * For a page of people who work here. Nobody is one of them, and nothing may be asked for, before
 * the server has said so: `isStudio` is false until then, and stays so when it cannot be asked
 * (`hasFailed`, with `retry`). A client is sent to the portal. The server refuses them all the same.
 */
export function useStudioOnly() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const session = useWorkspaceSession()?.currentWorkspace ?? undefined;
  const asked = useQuery({
    queryKey: ["workspace-current", "projects"],
    queryFn: () => api.getCurrentWorkspace(),
    enabled: session === undefined,
  });
  const workspace = session ?? asked.data;
  const isKnown = workspace !== undefined;
  const isStudio = workspace?._perm?.actions.includes("view_studio") ?? false;
  React.useEffect(() => {
    if (isKnown && !isStudio) router.replace("/portal");
  }, [isKnown, isStudio, router]);
  return {
    workspace,
    isKnown,
    isStudio,
    hasFailed: !isKnown && asked.isError,
    retry: () => void queryClient.invalidateQueries({ queryKey: ["workspace-current"] }),
  };
}
