"use client";

import * as React from "react";
import { io, type Socket } from "socket.io-client";
import { getRealtimeSocketOrigin } from "@/lib/realtime-url";

export type ChatConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline";

interface ChatRealtimeContextValue {
  socket: Socket | null;
  connectionState: ChatConnectionState;
  connectionError: string | null;
  reconnect: () => void;
  joinChannel: (channelId: string) => () => void;
}

const ChatRealtimeContext =
  React.createContext<ChatRealtimeContextValue | null>(null);

export function ChatRealtimeProvider({
  enabled,
  workspaceSlug,
  children,
}: {
  enabled: boolean;
  workspaceSlug: string | null;
  children: React.ReactNode;
}) {
  const [socket, setSocket] = React.useState<Socket | null>(null);
  const [connectionState, setConnectionState] =
    React.useState<ChatConnectionState>("offline");
  const [connectionError, setConnectionError] = React.useState<string | null>(
    null,
  );
  const channelRefCounts = React.useRef(new Map<string, number>());

  React.useEffect(() => {
    if (!enabled || !workspaceSlug) return;

    const client = io(getRealtimeSocketOrigin(), {
      path: "/socket.io",
      withCredentials: true,
      auth: { workspaceSlug },
    });
    // Defer state writes so the effect body does not trigger cascading renders.
    queueMicrotask(() => {
      setSocket(client);
      setConnectionState("connecting");
      setConnectionError(null);
    });

    const joinRoom = (channelId: string) => {
      client.emit(
        "channel:join",
        channelId,
        (result?: { ok: boolean; code?: string }) => {
          if (!result?.ok) {
            setConnectionError("You no longer have access to that chat channel.");
          }
        },
      );
    };
    const handleConnect = () => {
      setConnectionState("connected");
      setConnectionError(null);
      for (const [channelId, referenceCount] of channelRefCounts.current) {
        if (referenceCount > 0) joinRoom(channelId);
      }
    };
    const handleDisconnect = () => setConnectionState("reconnecting");
    const handleConnectError = () => {
      setConnectionState("offline");
      setConnectionError("Live chat is reconnecting. Messages still send safely.");
    };
    const handleChatError = () => {
      setConnectionError("Live chat could not authorize an update. Refresh the channel.");
    };

    client.on("connect", handleConnect);
    client.on("disconnect", handleDisconnect);
    client.on("connect_error", handleConnectError);
    client.on("chat:error", handleChatError);

    return () => {
      client.off("connect", handleConnect);
      client.off("disconnect", handleDisconnect);
      client.off("connect_error", handleConnectError);
      client.off("chat:error", handleChatError);
      client.disconnect();
    };
  }, [enabled, workspaceSlug]);

  const reconnect = React.useCallback(() => {
    if (socket) {
      setConnectionState("connecting");
      setConnectionError(null);
      socket.connect();
    }
  }, [socket]);

  const joinChannel = React.useCallback(
    (channelId: string) => {
      const currentCount = channelRefCounts.current.get(channelId) ?? 0;
      channelRefCounts.current.set(channelId, currentCount + 1);
      if (currentCount === 0 && socket?.connected) {
        socket.emit(
          "channel:join",
          channelId,
          (result?: { ok: boolean; code?: string }) => {
            if (!result?.ok) {
              setConnectionError("You no longer have access to that chat channel.");
            }
          },
        );
      }

      return () => {
        const referenceCount = channelRefCounts.current.get(channelId) ?? 0;
        if (referenceCount <= 1) {
          channelRefCounts.current.delete(channelId);
          socket?.emit("channel:leave", channelId);
        } else {
          channelRefCounts.current.set(channelId, referenceCount - 1);
        }
      };
    },
    [socket],
  );

  const value = React.useMemo(
    () => ({
      socket,
      connectionState: enabled ? connectionState : "offline",
      connectionError: enabled ? connectionError : null,
      reconnect,
      joinChannel,
    }),
    [socket, enabled, connectionState, connectionError, reconnect, joinChannel],
  );

  return (
    <ChatRealtimeContext.Provider value={value}>
      {children}
    </ChatRealtimeContext.Provider>
  );
}

export function useChatRealtime() {
  const value = React.useContext(ChatRealtimeContext);
  if (!value) {
    throw new Error("useChatRealtime must be used within ChatRealtimeProvider.");
  }
  return value;
}
