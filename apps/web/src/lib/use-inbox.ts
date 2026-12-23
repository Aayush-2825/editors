"use client";

import { useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { InboxItem, InboxNotificationTab, InboxResponse, InboxTab } from "@repo/shared";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { useCursorList } from "@/lib/use-cursor-list";

/** Everything read for the Inbox. `NotificationProvider` marks it stale when something arrives. */
export const INBOX = ["inbox"] as const;
const LISTS = [...INBOX, "list"] as const;

const itemsOf = (page: InboxResponse) => page.items;

export const useInboxList = (tab: InboxTab) =>
  useCursorList<InboxResponse, InboxItem>({
    queryKey: [...LISTS, tab],
    fetchPage: (cursor, signal) => api.getInbox({ tab, cursor }, signal),
    itemsOf,
  });

/** Unread by tab, and the reviews that wait. Undefined until known, and without a workspace. */
export function useInboxCounts(workspaceSlug: string | null) {
  const { data } = useQuery({
    queryKey: [...INBOX, "count", workspaceSlug],
    queryFn: () => api.getInboxCount(),
    enabled: workspaceSlug !== null,
  });
  return data?.counts;
}

/** What is new. The reviews that wait are left out: each of them has told its reviewer once already. */
export const unreadOf = (counts: Record<InboxNotificationTab, number> | undefined) =>
  counts ? counts.mentions + counts.assigned + counts.updates : 0;

type Change = { id: string; read: boolean } | { id: string; done: true };

const changed = (items: InboxItem[], change: Change) =>
  "done" in change
    ? items.filter(({ id }) => id !== change.id)
    : items.map((item) => (item.id === change.id && item.kind === "notification" ? { ...item, isRead: change.read } : item));

/** Marks an item read, unread or done. It shows at once, and comes back if the server refuses. */
export function useInboxChange() {
  const client = useQueryClient();
  const { push } = useToast();
  const { mutate } = useMutation({
    mutationKey: INBOX,
    mutationFn: (change: Change) => ("done" in change ? api.archiveInboxItem(change.id) : api.readInboxItem(change.id, change.read)),
    onMutate: async (change) => {
      // An answer on its way was written before this change.
      await client.cancelQueries({ queryKey: LISTS });
      client.setQueriesData<InfiniteData<InboxResponse>>(
        { queryKey: LISTS },
        (data) => data && { ...data, pages: data.pages.map((page) => ({ ...page, items: changed(page.items, change) })) },
      );
    },
    onError: (error) => push({ message: errorCopy(error, "The Inbox could not be changed. Try again."), tone: "urgent" }),
    // Only the last of several: an earlier read would bring back what the later ones took away.
    onSettled: () => (client.isMutating({ mutationKey: INBOX }) === 1 ? client.invalidateQueries({ queryKey: INBOX }) : undefined),
  });
  return mutate;
}
