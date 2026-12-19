"use client";

import * as React from "react";
import { io, type Socket } from "socket.io-client";
import { onSessionBoundary } from "@/lib/session-boundary";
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
  onChannelJoined: (listener: (channelId: string) => void) => () => void;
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
  const joinedChannels = React.useRef(new Set<string>());
  const joiningChannels = React.useRef(new Set<string>());
  const requestJoinRef = React.useRef<((channelId: string) => void) | null>(null);
  const joinedListeners = React.useRef(new Set<(channelId: string) => void>());

  // The effect below disconnects and reconnects as the workspace is reloaded;
  // until then nothing may use the old connection.
  React.useEffect(
    () =>
      onSessionBoundary(() => {
        setSocket(null);
        setConnectionState("offline");
        setConnectionError(null);
      }),
    [],
  );

  React.useEffect(() => {
    if (!enabled || !workspaceSlug) return;

    const joined = joinedChannels.current;
    const joining = joiningChannels.current;
    const client = io(getRealtimeSocketOrigin(), {
      path: "/socket.io",
      withCredentials: true,
      auth: { workspaceSlug },
    });
    // Publish the new client after the effect body; socket events arrive later still.
    let disposed = false;
    queueMicrotask(() => {
      if (disposed) return;
      setSocket(client);
      setConnectionState("connecting");
      setConnectionError(null);
    });

    const joinRoom = (channelId: string) => {
      if (
        !client.connected ||
        (channelRefCounts.current.get(channelId) ?? 0) === 0 ||
        joinedChannels.current.has(channelId) ||
        joiningChannels.current.has(channelId)
      ) {
        return;
      }
      joiningChannels.current.add(channelId);
      client.timeout(5_000).emit(
        "channel:join",
        channelId,
        (error: Error | null, result?: { ok: boolean; code?: string }) => {
          joiningChannels.current.delete(channelId);
          if ((channelRefCounts.current.get(channelId) ?? 0) === 0) {
            client.emit("channel:leave", channelId);
            return;
          }
          if (!error && result?.ok) {
            joinedChannels.current.add(channelId);
            for (const listener of joinedListeners.current) listener(channelId);
            setConnectionError(null);
          } else {
            joinedChannels.current.delete(channelId);
            setConnectionError(
              result?.code === "FORBIDDEN"
                ? "You no longer have access to that chat channel."
                : "Could not join this chat channel. Reconnect to retry.",
            );
          }
        },
      );
    };
    requestJoinRef.current = joinRoom;
    let disconnectedTimer: ReturnType<typeof setTimeout> | null = null;
    // The server evicts a socket when access changes (§5.8): a removed member or a role
    // change. socket.io does not reconnect after "io server disconnect", so reconnect
    // once: the handshake loads the current role, and the channel re-joins below make
    // consumers refetch. If the handshake is refused with FORBIDDEN, stop for good.
    let evictionReconnectUsed = false;
    let forbidden = false;
    const handleConnect = () => {
      evictionReconnectUsed = false;
      forbidden = false;
      if (disconnectedTimer) {
        clearTimeout(disconnectedTimer);
        disconnectedTimer = null;
      }
      joinedChannels.current.clear();
      joiningChannels.current.clear();
      setConnectionState("connected");
      setConnectionError(null);
      for (const [channelId, referenceCount] of channelRefCounts.current) {
        if (referenceCount > 0) joinRoom(channelId);
      }
    };
    const handleDisconnect = (reason?: string) => {
      joinedChannels.current.clear();
      joiningChannels.current.clear();
      if (reason === "io server disconnect" && !evictionReconnectUsed && !forbidden) {
        evictionReconnectUsed = true;
        setConnectionState("connecting");
        client.connect();
        return;
      }
      setConnectionState("reconnecting");
      if (disconnectedTimer) clearTimeout(disconnectedTimer);
      disconnectedTimer = setTimeout(() => {
        setConnectionState("offline");
        setConnectionError("Live chat is offline. Reconnecting automatically…");
      }, 4_000);
    };
    const handleConnectError = (error: Error) => {
      setConnectionState("offline");
      const code = error.message || "connection failed";
      if (code === "FORBIDDEN") {
        forbidden = true;
        if (disconnectedTimer) {
          clearTimeout(disconnectedTimer);
          disconnectedTimer = null;
        }
        setConnectionError("You no longer have access to live chat in this workspace.");
        return;
      }
      setConnectionError(`Live chat connection failed (${code}). Check access and reconnect.`);
    };
    const handleChatError = (payload?: { code?: string; reason?: string }) => {
      const code = payload?.code ?? "UNKNOWN";
      setConnectionError(
        payload?.reason === "read_only"
          ? "This workspace is read-only. Live chat updates are disabled."
          : `Live chat could not authorize an update (${code}). Refresh the channel.`,
      );
    };

    client.on("connect", handleConnect);
    client.on("disconnect", handleDisconnect);
    client.on("connect_error", handleConnectError);
    client.on("chat:error", handleChatError);

    return () => {
      disposed = true;
      client.off("connect", handleConnect);
      client.off("disconnect", handleDisconnect);
      client.off("connect_error", handleConnectError);
      client.off("chat:error", handleChatError);
      if (disconnectedTimer) clearTimeout(disconnectedTimer);
      joined.clear();
      joining.clear();
      requestJoinRef.current = null;
      client.disconnect();
    };
  }, [enabled, workspaceSlug]);

  const reconnect = React.useCallback(() => {
    if (!socket) return;
    setConnectionState("connecting");
    setConnectionError(null);
    if (socket.connected) {
      for (const [channelId, referenceCount] of channelRefCounts.current) {
        if (referenceCount > 0) {
          joinedChannels.current.delete(channelId);
          joiningChannels.current.delete(channelId);
          requestJoinRef.current?.(channelId);
        }
      }
      return;
    }
    socket.connect();
  }, [socket]);

  const joinChannel = React.useCallback(
    (channelId: string) => {
      const currentCount = channelRefCounts.current.get(channelId) ?? 0;
      channelRefCounts.current.set(channelId, currentCount + 1);
      if (currentCount === 0) requestJoinRef.current?.(channelId);

      return () => {
        const referenceCount = channelRefCounts.current.get(channelId) ?? 0;
        if (referenceCount <= 1) {
          channelRefCounts.current.delete(channelId);
          joinedChannels.current.delete(channelId);
          joiningChannels.current.delete(channelId);
          socket?.emit("channel:leave", channelId);
        } else {
          channelRefCounts.current.set(channelId, referenceCount - 1);
        }
      };
    },
    [socket],
  );

  const onChannelJoined = React.useCallback(
    (listener: (channelId: string) => void) => {
      joinedListeners.current.add(listener);
      return () => joinedListeners.current.delete(listener);
    },
    [],
  );

  const value = React.useMemo(
    () => ({
      socket,
      connectionState: enabled ? connectionState : "offline",
      connectionError: enabled ? connectionError : null,
      reconnect,
      joinChannel,
      onChannelJoined,
    }),
    [socket, enabled, connectionState, connectionError, reconnect, joinChannel, onChannelJoined],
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
