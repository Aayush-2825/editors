"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useChatRealtime } from "@/components/chat/chat-realtime-provider";
import { useWorkspaceSession } from "@/components/providers";
import { INBOX, unreadOf, useInboxCounts } from "@/lib/use-inbox";

const UnreadContext = React.createContext<number | null>(null);

/**
 * How much of the Inbox is unread, for the badge. It is read again when something
 * arrives, when the connection is back, and when the window is: another tab may have
 * read some of it. The session boundary drops it with everything else that is cached.
 * What arrives is often about a project's videos (a version is ready, a review is
 * decided, a comment is written), so an open list of them, an open version, the review
 * queue and the tasks are read again too.
 */
export function NotificationProvider({ children }: { children: React.ReactNode }) {
  const client = useQueryClient();
  const { socket } = useChatRealtime();
  const counts = useInboxCounts(useWorkspaceSession()?.currentWorkspace?.workspace.slug ?? null);

  React.useEffect(() => {
    const readAgain = () => void client.invalidateQueries({ queryKey: INBOX });
    const onArrival = () => {
      readAgain();
      void client.invalidateQueries({ queryKey: ["edited"] });
      // The Edited section reads each video's task beside it, for its status.
      void client.invalidateQueries({ queryKey: ["tasks", "of-project"] });
      for (const queryKey of [["version"], ["review-queue"], ["tasks", "board"], ["tasks", "list"], ["tasks", "count"]]) {
        void client.invalidateQueries({ queryKey });
      }
    };
    window.addEventListener("focus", readAgain);
    socket?.on("notification:new", onArrival);
    socket?.on("connect", readAgain);
    return () => {
      window.removeEventListener("focus", readAgain);
      socket?.off("notification:new", onArrival);
      socket?.off("connect", readAgain);
    };
  }, [client, socket]);

  return <UnreadContext.Provider value={unreadOf(counts)}>{children}</UnreadContext.Provider>;
}

export function useWorkspaceNotifications(): { unreadCount: number } {
  const unreadCount = React.useContext(UnreadContext);
  if (unreadCount === null) throw new Error("useWorkspaceNotifications must be used within NotificationProvider.");
  return { unreadCount };
}
