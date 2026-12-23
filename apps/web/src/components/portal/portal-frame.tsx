"use client";

import type * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { ClientPortalShell } from "@/components/shell/client-portal-shell";
import { api } from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";

/** Whose portal it is and who is signed in: names only, so one video of the list is enough. */
async function readNames() {
  if (!(await hasActiveSession())) return null;
  const [{ workspace, client }, { user }] = await Promise.all([api.getPortalContext(undefined, { limit: 1 }), api.getMe()]);
  return { workspace, client, user };
}

/** The shell of every page below `/portal`. A page says itself when it cannot be shown. */
export function PortalFrame({ children }: { children: React.ReactNode }) {
  const { data } = useQuery({ queryKey: ["portal", "names"], queryFn: readNames, retry: false });
  return (
    <ClientPortalShell
      workspaceName={data?.workspace?.name}
      workspaceStatus={data?.workspace?.status}
      clientName={data?.client?.company ?? data?.client?.name}
      user={data?.user}
    >
      {children}
    </ClientPortalShell>
  );
}
