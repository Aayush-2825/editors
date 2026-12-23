"use client";

import * as React from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { Toaster } from "@repo/ui";
import {
  api,
  type MeResponse,
  type WorkspaceCurrentResponse,
} from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";
import { resolveHostContext } from "@/lib/tenant";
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
    retry: false,
  });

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
  // Client reviewers join the realtime connection for notifications only; the
  // server still blocks every chat channel for them.
  const enabled = Boolean(workspaceSlug) && canConnectToWorkspaceRealtime(role);

  return (
    <ChatRealtimeProvider enabled={enabled} workspaceSlug={workspaceSlug}>
      <NotificationProvider>{children}</NotificationProvider>
    </ChatRealtimeProvider>
  );
}

/** `codec.rail.pinned.<email>` was written before the key used the user id. */
function removeStoredEmails() {
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith("codec.") && key.includes("@")) window.localStorage.removeItem(key);
    }
  } catch {
    // Storage can be blocked, and then there is nothing in it.
  }
}

/**
 * Drops every query, finished or not. Nothing is refetched from here: what is
 * still on screen asks again when it next renders.
 */
function clearCache(client: QueryClient) {
  client.getMutationCache().clear();
  void client.cancelQueries();
  client.removeQueries();
}

export function AppProviders({ children }: { children: React.ReactNode }) {
  const [queryClient] = React.useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000,
            gcTime: 5 * 60_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  React.useEffect(() => {
    removeStoredEmails();
    return onSessionBoundary(() => {
      clearCache(queryClient);
      removeStoredEmails();
    });
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <WorkspaceSessionProvider>
        {/* URL state for the pages that keep it there; its router hook needs a boundary. */}
        <NuqsAdapter>
          <UploadsProvider>{children}</UploadsProvider>
        </NuqsAdapter>
        <Toaster
          position="bottom-right"
          offset={{ bottom: 24, right: 24 }}
          mobileOffset={{ bottom: 88, left: 16, right: 16 }}
          closeButton
        />
      </WorkspaceSessionProvider>
    </QueryClientProvider>
  );
}
