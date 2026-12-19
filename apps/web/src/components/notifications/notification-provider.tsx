"use client";

import * as React from "react";
import { onSessionBoundary } from "@/lib/session-boundary";
import { api } from "@/lib/api-client";
import { useWorkspaceSession } from "@/components/providers";
import { useChatRealtime } from "@/components/chat/chat-realtime-provider";

export interface WorkspaceNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  linkUrl: string | null;
  isRead: boolean;
  createdAt: string;
}

interface NotificationContextValue {
  notifications: WorkspaceNotification[];
  unreadCount: number;
  isLoading: boolean;
  refresh: () => Promise<void>;
  markRead: (notificationId: string) => Promise<void>;
  markAllRead: () => Promise<void>;
}

const NotificationContext = React.createContext<NotificationContextValue | null>(
  null,
);

export function NotificationProvider({ children }: { children: React.ReactNode }) {
  const session = useWorkspaceSession();
  const workspaceSlug = session?.currentWorkspace?.workspace.slug ?? null;
  const { socket } = useChatRealtime();
  const [notifications, setNotifications] = React.useState<
    WorkspaceNotification[]
  >([]);
  const [unreadCount, setUnreadCount] = React.useState(0);
  const [isLoading, setIsLoading] = React.useState(false);

  /** Bumped at a session boundary, so a late answer for the last user is dropped. */
  const sessionRef = React.useRef(0);
  React.useEffect(
    () =>
      onSessionBoundary(() => {
        sessionRef.current += 1;
        setNotifications([]);
        setUnreadCount(0);
        setIsLoading(false);
      }),
    [],
  );

  const load = React.useCallback(
    async (options: { withSpinner?: boolean } = {}) => {
      if (!workspaceSlug) {
        setNotifications([]);
        setUnreadCount(0);
        return;
      }
      if (options.withSpinner) setIsLoading(true);
      try {
        const asked = sessionRef.current;
        const res = await api.listNotifications(workspaceSlug);
        if (asked !== sessionRef.current) return;
        setNotifications(res.notifications);
        setUnreadCount(res.unreadCount ?? 0);
      } catch {
        // The notification centre stays quiet when the API is unreachable.
      } finally {
        if (options.withSpinner) setIsLoading(false);
      }
    },
    [workspaceSlug],
  );

  React.useEffect(() => {
    let active = true;
    void (async () => {
      // Yield first so the effect body never updates state synchronously.
      await Promise.resolve();
      if (!active) return;
      await load();
    })();
    return () => {
      active = false;
    };
  }, [load]);

  React.useEffect(() => {
    if (!socket) return;
    // This socket belongs to whoever was signed in when it was opened.
    const openedIn = sessionRef.current;
    const handleNew = (incoming: WorkspaceNotification) => {
      if (!incoming?.id || openedIn !== sessionRef.current) return;
      setNotifications((current) => {
        if (current.some((item) => item.id === incoming.id)) return current;
        return [incoming, ...current].slice(0, 50);
      });
      setUnreadCount((current) => current + 1);
    };
    socket.on("notification:new", handleNew);
    return () => {
      socket.off("notification:new", handleNew);
    };
  }, [socket]);

  const markRead = React.useCallback(
    async (notificationId: string) => {
      setNotifications((current) =>
        current.map((item) =>
          item.id === notificationId ? { ...item, isRead: true } : item,
        ),
      );
      setUnreadCount((current) => Math.max(0, current - 1));
      if (!workspaceSlug) return;
      try {
        await api.markNotificationRead(notificationId, workspaceSlug);
      } catch {
        await load();
      }
    },
    [workspaceSlug, load],
  );

  const markAllRead = React.useCallback(async () => {
    setNotifications((current) => current.map((item) => ({ ...item, isRead: true })));
    setUnreadCount(0);
    if (!workspaceSlug) return;
    try {
      await api.markAllNotificationsRead(workspaceSlug);
    } catch {
      await load();
    }
  }, [workspaceSlug, load]);

  const value = React.useMemo<NotificationContextValue>(
    () => ({
      notifications,
      unreadCount,
      isLoading,
      refresh: () => load({ withSpinner: true }),
      markRead,
      markAllRead,
    }),
    [notifications, unreadCount, isLoading, load, markRead, markAllRead],
  );

  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  );
}

export function useWorkspaceNotifications(): NotificationContextValue {
  const value = React.useContext(NotificationContext);
  if (!value) {
    throw new Error(
      "useWorkspaceNotifications must be used within NotificationProvider.",
    );
  }
  return value;
}
