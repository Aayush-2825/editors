"use client";

import * as React from "react";
import Link from "next/link";
import { MessageSquareIcon, SendIcon, XIcon } from "lucide-react";
import { Badge, Button, Input } from "@repo/ui";
import { api, ApiClientError } from "@/lib/api-client";
import { useChatRealtime } from "./chat-realtime-provider";

type QuickChatChannel = Awaited<ReturnType<typeof api.listChannels>>["channels"][number];
type QuickChatMessage = Awaited<
  ReturnType<typeof api.listChannelMessages>
>["messages"][number];

const mergeMessages = (
  current: QuickChatMessage[],
  incoming: QuickChatMessage[],
) =>
  Array.from(
    new Map([...current, ...incoming].map((message) => [message.id, message])),
  )
    .map(([, message]) => message)
    .sort(
      (left, right) =>
        new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime(),
    )
    .slice(-30);

export function QuickChatDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { socket, connectionState, joinChannel, onChannelJoined } = useChatRealtime();
  const [channels, setChannels] = React.useState<QuickChatChannel[]>([]);
  const [activeChannelId, setActiveChannelId] = React.useState("");
  const [messages, setMessages] = React.useState<QuickChatMessage[]>([]);
  const [draft, setDraft] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [sending, setSending] = React.useState(false);
  const [loadedMessageKey, setLoadedMessageKey] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const activeChannelIdRef = React.useRef(activeChannelId);

  React.useEffect(() => {
    activeChannelIdRef.current = activeChannelId;
  }, [activeChannelId]);

  const refreshMessages = React.useCallback(async (channelId: string) => {
    const response = await api.listChannelMessages(channelId, undefined, {
      limit: 30,
    });
    setMessages((current) => mergeMessages(current, response.messages));
  }, []);

  React.useEffect(() => {
    if (!open) return;
    let active = true;
    void api
      .listChannels()
      .then((response) => {
        if (!active) return;
        setChannels(response.channels);
        setError(null);
        const selected = response.channels.find(
          (channel) => channel.id === activeChannelIdRef.current,
        );
        setActiveChannelId(selected?.id ?? response.channels[0]?.id ?? "");
      })
      .catch((cause) => {
        if (active) {
          setError(
            cause instanceof ApiClientError
              ? cause.message
              : "Could not load chat channels.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  React.useEffect(() => {
    if (!open || !activeChannelId) return;
    let active = true;
    void api
      .listChannelMessages(activeChannelId, undefined, { limit: 30 })
      .then((response) => {
        if (active) {
          setMessages(response.messages);
          setError(null);
          setLoadedMessageKey(activeChannelId);
        }
      })
      .catch((cause) => {
        if (active) {
          setError(
            cause instanceof ApiClientError
              ? cause.message
              : "Could not load channel messages.",
          );
          setLoadedMessageKey(activeChannelId);
        }
      });
    return () => {
      active = false;
    };
  }, [activeChannelId, open]);
  const messagesLoading = Boolean(
    open && activeChannelId && loadedMessageKey !== activeChannelId,
  );

  React.useEffect(() => {
    if (!open || !activeChannelId || !socket) return;
    const refresh = () => {
      void refreshMessages(activeChannelId).catch(() =>
        setError("Could not refresh the latest messages."),
      );
    };
    const handleServerEvent = (event: {
      channelId?: string;
      type?: string;
      messageId?: string;
      message?: Partial<QuickChatMessage>;
    }) => {
      if (event.channelId !== activeChannelId) return;
      if (event.type === "message.deleted" && event.messageId) {
        setMessages((current) =>
          current.filter((message) => message.id !== event.messageId),
        );
      } else if (event.message?.id) {
        setMessages((current) =>
          mergeMessages(current, [event.message as QuickChatMessage]),
        );
      }
      refresh();
    };
    const unsubscribeJoined = onChannelJoined((joinedChannelId) => {
      if (joinedChannelId === activeChannelId) refresh();
    });
    socket.on("chat:refresh", handleServerEvent);
    socket.on("chat:event", handleServerEvent);
    return () => {
      socket.off("chat:refresh", handleServerEvent);
      socket.off("chat:event", handleServerEvent);
      unsubscribeJoined();
    };
  }, [activeChannelId, onChannelJoined, open, refreshMessages, socket]);

  React.useEffect(() => {
    if (!open || !activeChannelId) return;
    return joinChannel(activeChannelId);
  }, [activeChannelId, joinChannel, open]);

  React.useEffect(() => {
    if (!open || !activeChannelId) return;
    void api.markChannelRead(activeChannelId).catch(() => undefined);
  }, [activeChannelId, open]);

  const handleSend = async (event: React.FormEvent) => {
    event.preventDefault();
    const body = draft.trim();
    if (!activeChannelId || !body || sending) return;
    setSending(true);
    setError(null);
    try {
      const response = await api.sendChannelMessage(activeChannelId, body);
      setMessages((current) => mergeMessages(current, [response.message]));
      setDraft("");
    } catch (cause) {
      setError(
        cause instanceof ApiClientError
          ? cause.message
          : "Could not send this message.",
      );
    } finally {
      setSending(false);
    }
  };

  if (!open) return null;

  return (
    <aside
      aria-label="Quick Studio Chat"
      className="fixed inset-y-0 right-0 z-50 flex w-full max-w-sm flex-col border-l border-border bg-surface p-4 shadow-2xl"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <MessageSquareIcon className="size-4 shrink-0 text-status-attention-fg" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-foreground">
              Quick Studio Chat
            </p>
            <p className="text-xs text-muted-foreground">
              {connectionState === "connected"
                ? "Live updates on"
                : "Live updates reconnecting"}
            </p>
          </div>
          <Badge variant={connectionState === "connected" ? "secondary" : "outline"}>
            {connectionState === "connected" ? "Live" : "Offline"}
          </Badge>
        </div>
        <div className="flex items-center gap-1">
          <Link
            href="/chat"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-xs text-status-attention-fg hover:bg-secondary"
          >
            Full view
          </Link>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Close quick chat"
            onClick={onClose}
          >
            <XIcon className="size-4" />
          </Button>
        </div>
      </div>

      <label className="mt-3 space-y-1 text-xs text-muted-foreground">
        <span>Conversation</span>
        <select
          aria-label="Quick chat conversation"
          value={activeChannelId}
          onChange={(event) => setActiveChannelId(event.target.value)}
          disabled={loading || channels.length === 0}
          className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-sm text-foreground"
        >
          {channels.length === 0 ? <option value="">No channels available</option> : null}
          {channels.map((channel) => (
            <option key={channel.id} value={channel.id}>
              {channel.kind === "dm" ? "@" : "#"}
              {channel.name}
            </option>
          ))}
        </select>
      </label>

      <div
        aria-live="polite"
        className="my-3 flex-1 space-y-1 overflow-y-auto pr-1"
      >
        {loading || messagesLoading ? (
          <p className="py-8 text-center text-xs text-muted-foreground">
            Loading conversation…
          </p>
        ) : messages.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">
            No messages here yet. Start the conversation.
          </p>
        ) : (
          messages.map((message) => (
            <article
              key={message.id}
              className="rounded-lg px-2.5 py-2 transition-colors hover:bg-secondary/40"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate font-medium text-foreground">
                  {message.authorName}
                </span>
                <time className="shrink-0 text-muted-foreground">
                  {new Date(message.createdAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words text-xs text-foreground/90">
                {message.body}
              </p>
            </article>
          ))
        )}
      </div>

      {error ? (
        <p role="alert" className="mb-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <form className="flex gap-2 border-t border-border pt-3" onSubmit={handleSend}>
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Write a message…"
          aria-label="Quick chat message"
          disabled={!activeChannelId || sending}
          className="h-9 text-xs"
        />
        <Button
          type="submit"
          size="icon-sm"
          aria-label="Send quick chat message"
          disabled={!activeChannelId || !draft.trim() || sending}
        >
          <SendIcon className="size-3.5" />
        </Button>
      </form>
    </aside>
  );
}
