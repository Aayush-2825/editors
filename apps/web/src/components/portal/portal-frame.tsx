"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { ClientPortalShell } from "@/components/shell/client-portal-shell";
import { api } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { STATE_POLL_MS } from "@/lib/state-poll";

/** Who is signed in, or null for nobody. A session that could not be read is neither, and throws. */
async function readUser() {
  const { data, error } = await authClient.getSession();
  if (error) throw error;
  return data?.user ? (await api.getMe()).user : null;
}

const isRefused = (error: unknown) => (error as { status?: number } | null)?.status === 401;

/** Whose portal it is: names and status only, so one video of the list is enough. */
async function readPortalNames() {
  const { workspace, client } = await api.getPortalContext(undefined, { limit: 1 });
  return { workspace, client };
}

/** The shell of every page below `/portal`. A page says itself when it cannot be shown. */
export function PortalFrame({ children }: { children: React.ReactNode }) {
  // Asked again until there is an answer, and then no more: the poll below must cost one
  // request, not three. "Nobody" and a refusal are answers too.
  const { data: user, error, errorUpdateCount } = useQuery({
    queryKey: ["portal", "user"],
    queryFn: readUser,
    retry: false,
    refetchInterval: ({ state }) => (state.data !== undefined || isRefused(state.error) ? false : STATE_POLL_MS),
    refetchIntervalInBackground: false,
  });
  // Not `isError`, which is false again each time it asks.
  const isRetrying = user === undefined && errorUpdateCount > 0 && !isRefused(error);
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
      {isRetrying ? (
        <p role="status" className="text-body text-fg-secondary">
          Your account details have not loaded yet. Trying again.
        </p>
      ) : null}
      <React.Fragment key={seen.turn}>{children}</React.Fragment>
    </ClientPortalShell>
  );
}
