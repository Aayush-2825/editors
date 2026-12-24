"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  type MeResponse,
  type WorkspaceCurrentResponse,
} from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";
import { resolveHostContext } from "@/lib/tenant";
import { STATE_POLL_MS } from "@/lib/state-poll";
import { canConnectToWorkspaceRealtime } from "@repo/shared";
import { onSessionBoundary } from "@/lib/session-boundary";
import { ChatRealtimeProvider } from "@/components/chat/chat-realtime-provider";
import { NotificationProvider } from "@/components/notifications/notification-provider";
import { UploadsProvider } from "@/components/uploads/uploads-provider";

interface WorkspaceSessionContextValue {
  currentWorkspace: WorkspaceCurrentResponse | null;
  me: MeResponse | null;
}

const WorkspaceSessionContext =
  React.createContext<WorkspaceSessionContextValue | null>(null);

export function useWorkspaceSession(): WorkspaceSessionContextValue | null {
  return React.useContext(WorkspaceSessionContext);
}

function WorkspaceSessionProvider({ children }: { children: React.ReactNode }) {
  const hostCtx = React.useMemo(() => {
    if (typeof window === "undefined") {
      return { mode: "control-plane" as const, slug: null };
    }
    return resolveHostContext(window.location.host);
  }, []);

  // A boundary removes the queries below; rendering again is what drops their
  // old results from the context.
  const [, renderAgain] = React.useReducer((count: number) => count + 1, 0);
  React.useEffect(() => onSessionBoundary(renderAgain), []);
  const queryClient = useQueryClient();

  const { data: sessionActive } = useQuery({
    queryKey: ["auth-session-active", hostCtx.slug ?? "control"],
    queryFn: () => hasActiveSession(),
    staleTime: 60_000,
    retry: false,
  });

  const { data: meData } = useQuery({
    queryKey: ["me", hostCtx.slug ?? "control"],
    queryFn: () => api.getMe(),
    enabled: Boolean(sessionActive),
    staleTime: 60_000,
    retry: false,
  });

  const { data: currentWs } = useQuery({
    queryKey: ["workspace-current", hostCtx.slug],
    queryFn: () => api.getCurrentWorkspace(hostCtx.slug!),
    enabled: Boolean(sessionActive && hostCtx.mode === "tenant" && hostCtx.slug),
    staleTime: 60_000,
    refetchInterval: STATE_POLL_MS,
    retry: false,
  });

  // A new state changes what every `_perm` says: read it all again.
  const status = currentWs?.workspace.status;
  const known = React.useRef(status);
  React.useEffect(() => {
    if (known.current && status && known.current !== status) void queryClient.invalidateQueries();
    known.current = status;
  }, [status, queryClient]);

  const value = React.useMemo<WorkspaceSessionContextValue>(
    () => ({
      currentWorkspace: currentWs ?? null,
      me: meData ?? null,
    }),
    [currentWs, meData],
  );

  return (
    <WorkspaceSessionContext.Provider value={value}>
      <WorkspaceChatRealtime>{children}</WorkspaceChatRealtime>
    </WorkspaceSessionContext.Provider>
  );
}

function WorkspaceChatRealtime({ children }: { children: React.ReactNode }) {
  const session = useWorkspaceSession();
  const workspaceSlug = session?.currentWorkspace?.workspace.slug ?? null;
  const role = session?.currentWorkspace?.actor.role ?? null;
  // A client reviewer on their security page joins for notifications only; the
  // server still blocks every chat channel for them. The portal has no connection.
  const enabled = Boolean(workspaceSlug) && canConnectToWorkspaceRealtime(role);

  return (
    <ChatRealtimeProvider enabled={enabled} workspaceSlug={workspaceSlug}>
      <NotificationProvider>{children}</NotificationProvider>
    </ChatRealtimeProvider>
  );
}

/** What the studio's pages share: who is signed in, the chat's connection, notifications and uploads. */
export function StaffProviders({ children }: { children: React.ReactNode }) {
  return (
    <WorkspaceSessionProvider>
      <UploadsProvider>{children}</UploadsProvider>
    </WorkspaceSessionProvider>
  );
}
