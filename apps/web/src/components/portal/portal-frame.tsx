"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { ClientPortalShell } from "@/components/shell/client-portal-shell";
import { api } from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";
import { STATE_POLL_MS } from "@/lib/state-poll";

/** Who is signed in. Read once: the poll below must cost one request, not three. */
async function readUser() {
  if (!(await hasActiveSession())) return null;
  return (await api.getMe()).user;
}

/** Whose portal it is: names and status only, so one video of the list is enough. */
async function readPortalNames() {
  const { workspace, client } = await api.getPortalContext(undefined, { limit: 1 });
  return { workspace, client };
}

/** The shell of every page below `/portal`. A page says itself when it cannot be shown. */
export function PortalFrame({ children }: { children: React.ReactNode }) {
  const { data: user } = useQuery({ queryKey: ["portal", "user"], queryFn: readUser, retry: false });
  const { data } = useQuery({
    queryKey: ["portal", "names"],
    queryFn: readPortalNames,
    enabled: Boolean(user),
    retry: false,
    refetchInterval: STATE_POLL_MS,
    refetchIntervalInBackground: false,
  });
  // A lock or its lifting changes what the page below may do: it is opened afresh. A payment
  // merely overdue changes nothing there, and must not cost a half-written note.
  const status = data?.workspace?.status;
  const isLocked = status === undefined ? undefined : status === "read_only";
  const [seen, setSeen] = React.useState({ isLocked, turn: 0 });
  if (isLocked !== undefined && isLocked !== seen.isLocked) {
    setSeen({ isLocked, turn: seen.isLocked === undefined ? seen.turn : seen.turn + 1 });
  }
  return (
    <ClientPortalShell
      workspaceName={data?.workspace?.name}
      workspaceStatus={data?.workspace?.status}
      clientName={data?.client?.company ?? data?.client?.name}
      user={user ?? undefined}
    >
      <React.Fragment key={seen.turn}>{children}</React.Fragment>
    </ClientPortalShell>
  );
}
