"use client";

import * as React from "react";
import Link from "next/link";
import {
  AtSignIcon,
  ArrowLeftIcon,
  CheckIcon,
  Edit2Icon,
  HashIcon,
  Link2Icon,
  MessageSquareIcon,
  PaperclipIcon,
  PinIcon,
  PlusIcon,
  ReplyIcon,
  SearchIcon,
  SendIcon,
  SmilePlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  CHAT_REACTION_EMOJIS,
} from "@repo/shared";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  toast,
} from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { useChatRealtime } from "@/components/chat/chat-realtime-provider";
import {
  api,
  type Perm,
  type WorkspaceCurrentResponse,
  type WorkspaceMemberRow,
  type WorkspaceProjectRow,
} from "@/lib/api-client";
import { locked, offers } from "@/lib/perm";
import { errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { Button as FlatButton } from "@/components/ui/button";
import { useWorkspaceSession } from "@/components/providers";
import { fetchAllMembers, fetchAllProjects, MEMBERS_CUT, PROJECTS_CUT } from "@/lib/use-cursor-list";
import { CodecArt } from "@/components/icons/codec-art";

type ChatChannel = Awaited<ReturnType<typeof api.listChannels>>["channels"][number];
type ChatMessage = Awaited<
  ReturnType<typeof api.listChannelMessages>
>["messages"][number];

const mergeChatMessages = (
  current: ChatMessage[],
  incoming: ChatMessage[],
) =>
  Array.from(
    new Map(
      [...current, ...incoming].map((message) => [message.id, message] as const),
    ).values(),
  ).sort(
    (left, right) =>
      new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime(),
  );

export default function ChatPage() {
  const [current, setCurrent] = React.useState<WorkspaceCurrentResponse | null>(null);
  const [channels, setChannels] = React.useState<ChatChannel[]>([]);
  const [members, setMembers] = React.useState<WorkspaceMemberRow[]>([]);
  const [membersCut, setMembersCut] = React.useState(false);
  const [projects, setProjects] = React.useState<WorkspaceProjectRow[]>([]);
  const [projectsCut, setProjectsCut] = React.useState(false);
  const [activeChannelId, setActiveChannelId] = React.useState<string>("");
  const [messages, setMessages] = React.useState<ChatMessage[]>([]);
  const [onlineUserIds, setOnlineUserIds] = React.useState<string[]>([]);
  const [typingUsers, setTypingUsers] = React.useState<string[]>([]);
  const [draft, setDraft] = React.useState("");
  const [channelQuery, setChannelQuery] = React.useState("");
  const [messageSearchInput, setMessageSearchInput] = React.useState("");
  const [messageQuery, setMessageQuery] = React.useState("");
  const [dmUserId, setDmUserId] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [loadingOlder, setLoadingOlder] = React.useState(false);
  const [loadedMessageKey, setLoadedMessageKey] = React.useState("");
  const [hasMoreMessages, setHasMoreMessages] = React.useState(false);
  const [nextMessageCursor, setNextMessageCursor] = React.useState<{
    createdAt: string;
    id: string;
  } | null>(null);
  const [messageError, setMessageError] = React.useState<string | null>(null);
  const {
    socket,
    connectionState,
    connectionError,
    reconnect: reconnectSocket,
    joinChannel,
    onChannelJoined,
  } = useChatRealtime();
  const [mobilePane, setMobilePane] = React.useState<"channels" | "messages">(
    "channels",
  );
  const [sending, setSending] = React.useState(false);

  // Discord-like UI states
  const [createOpen, setCreateOpen] = React.useState(false);
  const [newChannelName, setNewChannelName] = React.useState("");
  const [newChannelKind, setNewChannelKind] = React.useState<"workspace" | "project">(
    "workspace",
  );
  const [newChannelProjectId, setNewChannelProjectId] = React.useState("");
  const [threadParentId, setThreadParentId] = React.useState<string | null>(null);
  const [threadDraft, setThreadDraft] = React.useState("");
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editingBody, setEditingBody] = React.useState("");
  const [showPinnedOnly, setShowPinnedOnly] = React.useState(false);
  const [reactPickerMsgId, setReactPickerMsgId] = React.useState<string | null>(null);
  const [attachedProjectId, setAttachedProjectId] = React.useState<string>("");
  const [mentionQuery, setMentionQuery] = React.useState<string | null>(null);

  const activeChannelIdRef = React.useRef(activeChannelId);
  const refreshMessagesRef = React.useRef<(channelId: string) => Promise<void>>(
    async () => undefined,
  );

  const [perm, setPerm] = React.useState<Perm>();

  const refreshChannels = React.useCallback(async () => {
    const chRes = await api.listChannels();
    setChannels(chRes.channels);
    setPerm(chRes._perm);
  }, []);

  // A lock or its lifting changes what may be done here: ask again when the session says so.
  const liveStatus = useWorkspaceSession()?.currentWorkspace?.workspace.status;
  const knownStatus = React.useRef(liveStatus);
  React.useEffect(() => {
    if (knownStatus.current && liveStatus !== knownStatus.current) void refreshChannels().catch(() => undefined);
    knownStatus.current = liveStatus;
  }, [liveStatus, refreshChannels]);

  const refreshMessages = React.useCallback(
    async (channelId: string) => {
      const res = await api.listChannelMessages(channelId, undefined, {
        limit: 50,
        q: messageQuery || undefined,
      });
      if (channelId !== activeChannelIdRef.current) return;
      setMessages((currentMessages) =>
        messageQuery
          ? res.messages
          : mergeChatMessages(currentMessages, res.messages),
      );
      setHasMoreMessages(res.hasMore);
    },
    [messageQuery],
  );

  React.useEffect(() => {
    activeChannelIdRef.current = activeChannelId;
  }, [activeChannelId]);

  React.useEffect(() => {
    refreshMessagesRef.current = refreshMessages;
  }, [refreshMessages]);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [ws, chRes, memRes, projRes] = await Promise.all([
          api.getCurrentWorkspace(),
          api.listChannels(),
          fetchAllMembers().catch(() => ({ items: [], truncated: false })),
          fetchAllProjects().catch(() => ({ items: [], truncated: false })),
        ]);
        if (!active) return;
        setCurrent(ws);
        setChannels(chRes.channels);
        setPerm(chRes._perm);
        setMembers(memRes.items);
        setMembersCut(memRes.truncated);
        setProjects(projRes.items);
        setProjectsCut(projRes.truncated);
        const requestedChannelId =
          typeof window === "undefined"
            ? null
            : new URLSearchParams(window.location.search).get("channelId");
        const initialChannelId = chRes.channels.some(
          (channel) => channel.id === requestedChannelId,
        )
          ? requestedChannelId
          : chRes.channels[0]?.id;
        if (initialChannelId) {
          setActiveChannelId((prev) => prev || initialChannelId);
        }
      } catch (err) {
        if (active) {
          toast.error(errorCopy(err, "Could not load chat."));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const markChannelRead = React.useCallback((channelId: string) => {
    if (!channelId) return;
    void api
      .markChannelRead(channelId)
      .then(() => {
        setChannels((prev) =>
          prev.map((channel) =>
            channel.id === channelId
              ? { ...channel, unreadCount: 0 }
              : channel,
          ),
        );
      })
      .catch(() => undefined);
  }, []);

  React.useEffect(() => {
    if (!socket) return;

    const handlePresence = (payload: { onlineUserIds?: string[] }) => {      if (Array.isArray(payload?.onlineUserIds)) {
        setOnlineUserIds(payload.onlineUserIds);
      }
    };
    const handleTyping = (payload: {
      channelId: string;
      userName: string;
      isTyping: boolean;
    }) => {
      if (payload.channelId !== activeChannelIdRef.current) return;
      setTypingUsers((prev) =>
        payload.isTyping
          ? Array.from(new Set([...prev, payload.userName]))
          : prev.filter((name) => name !== payload.userName),
      );
    };
    const handleRefresh = (payload: { channelId?: string }) => {
      if (payload.channelId && payload.channelId === activeChannelIdRef.current) {
        void refreshMessagesRef.current(payload.channelId).catch((error: unknown) => {
          setMessageError(
            errorCopy(error, "Could not refresh this conversation."),
          );
        });
      }
    };
    const handleServerEvent = (event: {
      type?: string;
      channelId?: string;
      messageId?: string;
      message?: Partial<ChatMessage>;
      mutation?: Record<string, unknown>;
    }) => {
      if (!event?.channelId || event.channelId !== activeChannelIdRef.current) {
        return;
      }
      if (event.type === "message.deleted" && event.messageId) {
        setMessages((currentMessages) =>
          currentMessages.filter((message) => message.id !== event.messageId),
        );
      } else if (event.message?.id) {
        setMessages((currentMessages) =>
          mergeChatMessages(currentMessages, [event.message as ChatMessage]),
        );
      }
      void refreshMessagesRef.current(event.channelId).catch((error: unknown) => {
        setMessageError(
          errorCopy(error, "Could not refresh this conversation."),
        );
      });
      markChannelRead(event.channelId);
    };
    const unsubscribeJoined = onChannelJoined((channelId) => {
      if (channelId !== activeChannelIdRef.current) return;
      void refreshMessagesRef.current(channelId).catch((error: unknown) => {
        setMessageError(
          errorCopy(error, "Could not refresh chat after reconnecting."),
        );
      });
    });

    socket.on("presence:update", handlePresence);
    socket.on("chat:typing", handleTyping);
    socket.on("chat:refresh", handleRefresh);
    socket.on("chat:event", handleServerEvent);

    return () => {
      socket.off("presence:update", handlePresence);
      socket.off("chat:typing", handleTyping);
      socket.off("chat:refresh", handleRefresh);
      socket.off("chat:event", handleServerEvent);
      unsubscribeJoined();
    };
  }, [markChannelRead, onChannelJoined, socket]);

  React.useEffect(() => {
    if (!activeChannelId) return;
    return joinChannel(activeChannelId);
  }, [activeChannelId, joinChannel]);

  React.useEffect(() => {
    if (!activeChannelId) return;
    markChannelRead(activeChannelId);
  }, [activeChannelId, markChannelRead]);

  React.useEffect(() => {
    if (!activeChannelId) return;
    let active = true;
    activeChannelIdRef.current = activeChannelId;
    const messageKey = `${activeChannelId}:${messageQuery}`;
    void api
      .listChannelMessages(activeChannelId, undefined, {
        limit: 50,
        q: messageQuery || undefined,
      })
      .then((res) => {
        if (!active) return;
        setMessages(res.messages);
        setNextMessageCursor(res.nextCursor);
        setHasMoreMessages(res.hasMore);
        setMessageError(null);
        setLoadedMessageKey(messageKey);
      })
      .catch((error: unknown) => {
        if (active) {
          setMessageError(
            errorCopy(error, "Could not load messages for this channel."),
          );
          setLoadedMessageKey(messageKey);
        }
      });
    return () => {
      active = false;
    };
  }, [activeChannelId, messageQuery]);

  const canCreateCh = offers(perm, "manage_channels");
  const canPin = offers(perm, "moderate_messages");
  const sendLocked = locked(perm, "send_message");
  const lockReason = readOnlyReason(current?._perm?.actions.includes("view_billing") ?? false);

  const handleDraftChange = (val: string) => {
    setDraft(val);
    const match = val.match(/@([a-zA-Z0-9_]*)$/);
    setMentionQuery(match ? match[1]!.toLowerCase() : null);
    if (activeChannelId) {
      socket?.emit("chat:typing", {
        channelId: activeChannelId,
        isTyping: val.length > 0,
      });
    }
  };

  const insertMention = (name: string) => {
    const first = name.split(" ")[0] ?? name;
    setDraft((prev) => prev.replace(/@([a-zA-Z0-9_]*)$/, `@${first} `));
    setMentionQuery(null);
  };

  const handleSend = async (e: React.FormEvent, parentId?: string) => {
    e.preventDefault();
    const text = (parentId ? threadDraft : draft).trim();
    if (!activeChannelId || !text) return;
    setSending(true);
    try {
      const attachments =
        !parentId && attachedProjectId
          ? (() => {
              const p = projects.find((pr) => pr.id === attachedProjectId);
              return p
                ? [
                    {
                      kind: "project" as const,
                      id: p.id,
                      title: p.name,
                      url: `/projects/${encodeURIComponent(p.id)}`,
                    },
                  ]
                : undefined;
            })()
          : undefined;

      const res = await api.sendChannelMessage(
        activeChannelId,
        text,
        parentId,
        attachments,
      );
      setMessages((prev) =>
        mergeChatMessages(prev, [res.message]),
      );
      socket?.emit("chat:typing", {
        channelId: activeChannelId,
        isTyping: false,
      });
      if (parentId) {
        setThreadDraft("");
      } else {
        setDraft("");
        setAttachedProjectId("");
        setMentionQuery(null);
      }
    } catch (err) {
      toast.error(errorCopy(err, "Could not send."));
    } finally {
      setSending(false);
    }
  };

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !newChannelName.trim() ||
      (newChannelKind === "project" && !newChannelProjectId)
    ) {
      return;
    }
    try {
      const res = await api.createChannel({
        kind: newChannelKind,
        name: newChannelName.trim(),
        projectId:
          newChannelKind === "project" && newChannelProjectId
            ? newChannelProjectId
            : undefined,
      });
      setNewChannelName("");
      setNewChannelProjectId("");
      setCreateOpen(false);
      await refreshChannels();
      setActiveChannelId(res.channel.id);
      setMobilePane("messages");
      setThreadParentId(null);
      setShowPinnedOnly(false);
    } catch (err) {
      toast.error(errorCopy(err, "Failed to create channel."));
    }
  };

  const handleStartDm = async () => {
    if (!dmUserId) return;
    try {
      const res = await api.createDm(dmUserId);
      await refreshChannels();
      setActiveChannelId(res.channel.id);
      setDmUserId("");
      setMobilePane("messages");
      setThreadParentId(null);
      setShowPinnedOnly(false);
    } catch (err) {
      toast.error(errorCopy(err, "DM blocked by policy."));
    }
  };

  const handleToggleReaction = async (messageId: string, emoji: string) => {
    try {
      await api.toggleMessageReaction(messageId, emoji);
      setReactPickerMsgId(null);
      if (activeChannelId) {
        await refreshMessages(activeChannelId);
      }
    } catch (err) {
      toast.error(errorCopy(err, "Reaction failed."));
    }
  };

  const handleSaveEdit = async (messageId: string) => {
    if (!editingBody.trim()) return;
    try {
      await api.updateChatMessage(messageId, editingBody.trim());
      setEditingId(null);
      setEditingBody("");
      if (activeChannelId) {
        await refreshMessages(activeChannelId);
      }
    } catch (err) {
      toast.error(errorCopy(err, "Could not edit message."));
    }
  };

  const handleDeleteMessage = async (messageId: string) => {
    try {
      await api.deleteChatMessage(messageId);
      if (activeChannelId) {
        await refreshMessages(activeChannelId);
      }
    } catch (err) {
      toast.error(errorCopy(err, "Could not delete message."));
    }
  };

  const handleTogglePin = async (msg: ChatMessage) => {
    try {
      await api.pinChatMessage(msg.id, !msg.isPinned);
      if (activeChannelId) {
        await refreshMessages(activeChannelId);
      }
    } catch (err) {
      toast.error(errorCopy(err, "Could not update pin."));
    }
  };

  const handleMessageSearch = (event: React.FormEvent) => {
    event.preventDefault();
    setMessageQuery(messageSearchInput.trim());
  };

  const handleLoadOlder = async () => {
    if (!activeChannelId || !nextMessageCursor || loadingOlder) return;
    setLoadingOlder(true);
    setMessageError(null);
    try {
      const response = await api.listChannelMessages(
        activeChannelId,
        undefined,
        {
          limit: 50,
          q: messageQuery || undefined,
          before: nextMessageCursor,
        },
      );
      setMessages((currentMessages) =>
        mergeChatMessages(response.messages, currentMessages),
      );
      setNextMessageCursor(response.nextCursor);
      setHasMoreMessages(response.hasMore);
    } catch (error) {
      setMessageError(
        errorCopy(error, "Could not load older messages."),
      );
    } finally {
      setLoadingOlder(false);
    }
  };

  const selectChannel = (channelId: string) => {
    setActiveChannelId(channelId);
    setMobilePane("messages");
    setThreadParentId(null);
    setShowPinnedOnly(false);
    setTypingUsers([]);
  };

  const reconnect = () => {
    reconnectSocket();
  };

  const activeChannel = channels.find((c) => c.id === activeChannelId);
  const messagesLoading = Boolean(
    activeChannelId && loadedMessageKey !== `${activeChannelId}:${messageQuery}`,
  );
  const filteredChannels = channels.filter((channel) =>
    `${channel.name} ${channel.description ?? ""}`
      .toLowerCase()
      .includes(channelQuery.trim().toLowerCase()),
  );
  const workspaceChannels = filteredChannels.filter(
    (c) => c.kind === "workspace",
  );
  const projectChannels = filteredChannels.filter(
    (c) => c.kind === "project",
  );
  const dmChannels = filteredChannels.filter((c) => c.kind === "dm");

  const rootMessages = messages.filter((m) => !m.threadParentId);
  const pinnedCount = rootMessages.filter((m) => m.isPinned).length;
  const displayedMessages = showPinnedOnly
    ? rootMessages.filter((m) => m.isPinned)
    : rootMessages;

  const threadParent = threadParentId
    ? messages.find((m) => m.id === threadParentId) ?? null
    : null;
  const threadReplies = threadParentId
    ? messages.filter((m) => m.threadParentId === threadParentId)
    : [];

  const mentionCandidates =
    mentionQuery !== null
      ? members
          .filter(
            (m) =>
              m.role !== "client_reviewer" &&
              m.userId !== current?.actor.userId &&
              m.name.toLowerCase().includes(mentionQuery),
          )
          .slice(0, 5)
      : [];

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={current?.workspace.name ?? "Studio"}
      workspaceStatus={current?.workspace.status}
      breadcrumbs={[{ label: "Chat" }]}
      pageTitle="Chat"
      isPlatformAdmin={current?.actor.isPlatformAdmin}
      user={
        current
          ? {
              name: current.actor.name,
              email: current.actor.email,
              role: current.actor.role ?? undefined,
            }
          : null
      }
    >
      <div className="grid gap-4 lg:grid-cols-12">
        <aside
          aria-label="Conversations"
          className={`${mobilePane === "messages" ? "hidden" : "flex"} min-h-140 flex-col gap-4 rounded-2xl border border-border bg-surface p-4 lg:col-span-3 lg:flex`}
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                Conversations
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {loading ? "Loading channels…" : `${channels.length} available`}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {canCreateCh ? (
                <FlatButton
                flat
                  size="icon"
                  variant="ghost"
                  aria-label="Create channel"
                  disabledReason={locked(perm, "manage_channels") ? lockReason : undefined}
                  onClick={() => setCreateOpen(true)}
                >
                  <PlusIcon className="size-4" />
                </FlatButton>
              ) : null}
            </div>
          </div>

          <label className="relative block">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={channelQuery}
              onChange={(event) => setChannelQuery(event.target.value)}
              placeholder="Find a conversation"
              aria-label="Filter conversations"
              className="h-9 pl-9 text-xs"
            />
          </label>

          <div className="flex-1 space-y-4 overflow-y-auto">
            <div>
              <p className="mb-1 px-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                General
              </p>
              <div className="space-y-1">
                {workspaceChannels.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => selectChannel(c.id)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
                      c.id === activeChannelId
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
                    }`}
                  >
                    <HashIcon className="size-3.5 shrink-0" />
                    <span className="truncate">{c.name}</span>
                    {c.unreadCount && c.id !== activeChannelId ? (
                      <span className="ml-auto rounded-full bg-status-urgent px-1.5 py-0.5 text-xs font-semibold text-status-urgent-on">
                        {c.unreadCount > 99 ? "99+" : c.unreadCount}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>

            {projectChannels.length > 0 ? (
              <div>
                <p className="mb-1 px-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Projects
                </p>
                <div className="space-y-1">
                  {projectChannels.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => selectChannel(c.id)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
                        c.id === activeChannelId
                          ? "bg-secondary text-foreground"
                          : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
                      }`}
                    >
                      <HashIcon className="size-3.5 shrink-0" />
                      <span className="truncate">{c.name}</span>
                    {c.unreadCount && c.id !== activeChannelId ? (
                      <span className="ml-auto rounded-full bg-status-urgent px-1.5 py-0.5 text-xs font-semibold text-status-urgent-on">
                        {c.unreadCount > 99 ? "99+" : c.unreadCount}
                      </span>
                    ) : null}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <p className="mb-1 px-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Direct Messages
              </p>
              <div className="space-y-1">
                {dmChannels.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => selectChannel(c.id)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
                      c.id === activeChannelId
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
                    }`}
                  >
                    <AtSignIcon className="size-3.5 shrink-0" />
                    <span className="truncate">{c.name}</span>
                    {c.unreadCount && c.id !== activeChannelId ? (
                      <span className="ml-auto rounded-full bg-status-urgent px-1.5 py-0.5 text-xs font-semibold text-status-urgent-on">
                        {c.unreadCount > 99 ? "99+" : c.unreadCount}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
            {filteredChannels.length === 0 ? (
              <p className="rounded-lg px-2 py-4 text-xs text-muted-foreground">
                No conversations match “{channelQuery}”.
              </p>
            ) : null}
          </div>

          <div className="border-t border-border pt-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">
              Start a direct message · {onlineUserIds.length} online
            </p>
            <div className="flex gap-2">
              <select
                aria-label="Teammate for a direct message"
                value={dmUserId}
                onChange={(e) => setDmUserId(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-control bg-background px-2.5 py-1.5 text-xs text-foreground"
              >
                <option value="">Choose teammate</option>
                {members
                  .filter(
                    (m) =>
                      m.userId !== current?.actor.userId &&
                      m.role !== "client_reviewer",
                  )
                  .map((m) => (
                    <option key={m.id} value={m.userId}>
                      {onlineUserIds.includes(m.userId) ? "● " : "○ "}
                      {m.name} ({m.role})
                    </option>
                  ))}
              </select>
              <FlatButton
                flat
                size="sm"
                variant="secondary"
                onClick={() => void handleStartDm()}
                inert={!dmUserId}
                disabledReason={sendLocked ? lockReason : undefined}
              >
                DM
              </FlatButton>
            </div>
            {membersCut ? <p className="text-xs text-muted-foreground">{MEMBERS_CUT}</p> : null}
          </div>
        </aside>

        <section
          className={`${mobilePane === "channels" ? "hidden" : "flex"} min-h-140 flex-col justify-between rounded-2xl border border-border bg-surface p-4 lg:flex ${
            threadParent ? "lg:col-span-6" : "lg:col-span-9"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
            <div className="flex min-w-0 items-center gap-2">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Back to conversations"
                className="lg:hidden"
                onClick={() => setMobilePane("channels")}
              >
                <ArrowLeftIcon className="size-4" />
              </Button>
              {activeChannel?.kind === "dm" ? (
                <AtSignIcon className="size-4 text-muted-foreground" />
              ) : (
                <HashIcon className="size-4 text-muted-foreground" />
              )}
              <h3 className="truncate text-sm font-semibold text-foreground">
                {activeChannel?.name ?? "Select a channel"}
              </h3>
              {activeChannel?.description ? (
                <span className="hidden text-xs text-muted-foreground sm:inline">
                  — {activeChannel.description}
                </span>
              ) : null}
            </div>
            <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end">
              <Badge
                variant={connectionState === "connected" ? "secondary" : "outline"}
                className="gap-1.5"
              >
                <span
                  className={`size-1.5 rounded-full ${
                    connectionState === "connected"
                      ? "bg-emerald-400"
                      : connectionState === "connecting" ||
                          connectionState === "reconnecting"
                        ? "animate-pulse bg-amber-400"
                        : "bg-red-400"
                  }`}
                />
                {connectionState === "connected"
                  ? "Live"
                  : connectionState === "connecting"
                    ? "Connecting"
                    : connectionState === "reconnecting"
                      ? "Reconnecting"
                      : "Offline"}
              </Badge>
              <form
                className="flex min-w-0 flex-1 gap-1 sm:flex-initial"
                onSubmit={handleMessageSearch}
              >
                <Input
                  value={messageSearchInput}
                  onChange={(event) => setMessageSearchInput(event.target.value)}
                  placeholder="Search messages"
                  aria-label="Search messages in this channel"
                  className="h-8 min-w-0 sm:w-40"
                />
                <Button
                  type="submit"
                  size="icon-sm"
                  variant="outline"
                  aria-label="Search channel messages"
                >
                  <SearchIcon className="size-3.5" />
                </Button>
                {messageQuery ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setMessageSearchInput("");
                      setMessageQuery("");
                    }}
                  >
                    Clear
                  </Button>
                ) : null}
              </form>
              <Button
                size="sm"
                variant={showPinnedOnly ? "brand" : "ghost"}
                aria-pressed={showPinnedOnly}
                onClick={() => setShowPinnedOnly((p) => !p)}
                disabled={pinnedCount === 0}
              >
                <PinIcon className="size-3.5" />
                <span>Pinned ({pinnedCount})</span>
              </Button>
            </div>
          </div>

          {connectionError ? (
            <div
              role="alert"
              className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
            >
              <span>{connectionError}</span>
              <Button size="sm" variant="outline" onClick={reconnect}>
                Reconnect
              </Button>
            </div>
          ) : null}

          <div className="my-4 flex-1 space-y-3 overflow-y-auto pr-1">
            {hasMoreMessages ? (
              <div className="flex justify-center">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={loadingOlder}
                  onClick={() => void handleLoadOlder()}
                >
                  {loadingOlder ? "Loading older messages…" : "Load older messages"}
                </Button>
              </div>
            ) : null}
            {messageError ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                <span>{messageError}</span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (activeChannelId) {
                      void refreshMessages(activeChannelId).catch(() =>
                        setMessageError("Could not reload this conversation."),
                      );
                    }
                  }}
                >
                  Retry
                </Button>
              </div>
            ) : null}
            {messagesLoading ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                Loading messages…
              </p>
            ) : displayedMessages.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">
                {!showPinnedOnly && !messageQuery ? <CodecArt name="empty-chat" className="mx-auto mb-3" /> : null}
                {showPinnedOnly
                  ? "No pinned messages in this channel."
                  : messageQuery
                    ? "No messages match your search."
                    : "No messages yet. Start the conversation below."}
              </p>
            ) : (
              displayedMessages.map((msg) => {
                const isAuthor = msg.authorUserId === current?.actor.userId;
                const canDelete = isAuthor || offers(perm, "moderate_messages");
                const deleteLocked = isAuthor ? sendLocked : locked(perm, "moderate_messages");
                return (
                  <div
                    key={msg.id}
                    className={`group rounded-lg border-l-2 px-3 py-2.5 transition-colors ${
                      msg.isPinned
                        ? "border-amber-400 bg-amber-500/5"
                        : "border-transparent hover:bg-background/50"
                    }`}
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`size-2 rounded-full ${
                            onlineUserIds.includes(msg.authorUserId)
                              ? "bg-emerald-500"
                              : "bg-muted-foreground/40"
                          }`}
                        />
                        <span className="text-xs font-medium text-foreground">
                          {msg.authorName}
                        </span>
                        <span className="font-mono text-xs text-muted-foreground">
                          {new Date(msg.createdAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                        {msg.editedAt ? (
                          <span className="text-xs text-muted-foreground">
                            (edited)
                          </span>
                        ) : null}
                        {msg.isPinned ? (
                          <Badge variant="secondary">Pinned</Badge>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                        <FlatButton
                flat
                          size="icon"
                          variant="ghost"
                          aria-label="Add reaction"
                          aria-expanded={reactPickerMsgId === msg.id}
                          disabledReason={sendLocked ? lockReason : undefined}
                          onClick={() =>
                            setReactPickerMsgId((cur) =>
                              cur === msg.id ? null : msg.id,
                            )
                          }
                        >
                          <SmilePlusIcon className="size-3.5" />
                        </FlatButton>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Reply in thread"
                          onClick={() => setThreadParentId(msg.id)}
                        >
                          <ReplyIcon className="size-3.5" />
                        </Button>
                        {canPin ? (
                          <FlatButton
                flat
                            size="icon"
                            variant="ghost"
                            aria-label={msg.isPinned ? "Unpin message" : "Pin message"}
                            disabledReason={locked(perm, "moderate_messages") ? lockReason : undefined}
                            onClick={() => void handleTogglePin(msg)}
                          >
                            <PinIcon className="size-3.5" />
                          </FlatButton>
                        ) : null}
                        {isAuthor ? (
                          <FlatButton
                flat
                            size="icon"
                            variant="ghost"
                            aria-label="Edit message"
                            disabledReason={sendLocked ? lockReason : undefined}
                            onClick={() => {
                              setEditingId(msg.id);
                              setEditingBody(msg.body);
                            }}
                          >
                            <Edit2Icon className="size-3.5" />
                          </FlatButton>
                        ) : null}
                        {canDelete ? (
                          <FlatButton
                flat
                            size="icon"
                            variant="ghost"
                            aria-label="Delete message"
                            disabledReason={deleteLocked ? lockReason : undefined}
                            onClick={() => void handleDeleteMessage(msg.id)}
                          >
                            <Trash2Icon className="size-3.5" />
                          </FlatButton>
                        ) : null}
                      </div>
                    </div>

                    {editingId === msg.id ? (
                      <div className="mt-2 flex gap-2">
                        <Input
                          aria-label="Edit your message"
                          value={editingBody}
                          onChange={(e) => setEditingBody(e.target.value)}
                          className="h-8 text-sm"
                        />
                        <Button
                          size="sm"
                          aria-label="Save message"
                          onClick={() => void handleSaveEdit(msg.id)}
                        >
                          <CheckIcon className="size-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label="Cancel editing"
                          onClick={() => setEditingId(null)}
                        >
                          <XIcon className="size-3.5" />
                        </Button>
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap text-sm text-foreground/90">
                        {msg.body}
                      </p>
                    )}

                    {msg.attachments && msg.attachments.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {msg.attachments.map((att, idx) => (
                          <Link
                            key={`${msg.id}-att-${idx}`}
                            href={att.url}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-secondary/40 px-2.5 py-1 text-xs text-foreground hover:bg-secondary"
                          >
                            <Link2Icon className="size-3 text-amber-400" />
                            <span>{att.title}</span>
                          </Link>
                        ))}
                      </div>
                    ) : null}

                    {reactPickerMsgId === msg.id ? (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {CHAT_REACTION_EMOJIS.map((emoji) => (
                          <button
                            key={emoji}
                            type="button"
                            aria-label={`React with ${emoji}`}
                            onClick={() => void handleToggleReaction(msg.id, emoji)}
                            className="rounded-md border border-border bg-background px-2 py-0.5 text-xs hover:bg-secondary"
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {(msg.reactions.length > 0 || msg.replyCount > 0) ? (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {msg.reactions.map((r) => (
                          <button
                            key={r.emoji}
                            type="button"
                            aria-label={`${r.emoji}, ${r.count}`}
                            aria-pressed={r.reactedByMe}
                            onClick={() => void handleToggleReaction(msg.id, r.emoji)}
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors ${
                              r.reactedByMe
                                ? "border-amber-500/60 bg-amber-500/15 text-foreground"
                                : "border-border bg-background text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            <span>{r.emoji}</span>
                            <span className="font-mono text-xs">{r.count}</span>
                          </button>
                        ))}
                        {msg.replyCount > 0 ? (
                          <button
                            type="button"
                            onClick={() => setThreadParentId(msg.id)}
                            className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-fg-strong hover:bg-secondary/50"
                          >
                            <MessageSquareIcon className="size-3" />
                            <span>
                              {msg.replyCount}{" "}
                              {msg.replyCount === 1 ? "reply" : "replies"}
                            </span>
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>

          <div className="relative space-y-2 border-t border-border pt-3">
            {typingUsers.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                {typingUsers.join(", ")} {typingUsers.length === 1 ? "is" : "are"} typing…
              </p>
            ) : null}

            {mentionCandidates.length > 0 ? (
              <div className="absolute bottom-full left-0 z-20 mb-2 w-64 rounded-xl border border-border bg-surface p-1 shadow-xl">
                {mentionCandidates.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => insertMention(m.name)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-secondary"
                  >
                    <span className="font-medium text-foreground">{m.name}</span>
                    <span className="text-muted-foreground">{m.role}</span>
                  </button>
                ))}
              </div>
            ) : null}

            <form onSubmit={(e) => void handleSend(e)} className="flex flex-wrap gap-2">
              {projects.length > 0 ? (
                <select
                  aria-label="Attach project"
                  value={attachedProjectId}
                  onChange={(e) => setAttachedProjectId(e.target.value)}
                  className="max-w-40 rounded-lg border border-control bg-background px-2 py-1.5 text-xs text-foreground"
                >
                  <option value="">
                    <PaperclipIcon className="inline size-3" /> Attach project
                  </option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  {projectsCut ? <option disabled>{PROJECTS_CUT}</option> : null}
                </select>
              ) : null}
              <Input
                aria-label="Message"
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value)}
                placeholder={sendLocked ? "This workspace is read-only." : "Write a message… (use @ to mention teammates)"}
                disabled={!activeChannelId || sending || sendLocked}
                className="min-w-0 flex-1"
              />
              <FlatButton
                flat
                type="submit"
                variant="primary"
                inert={!activeChannelId || !draft.trim() || sending}
                disabledReason={sendLocked ? lockReason : undefined}
              >
                <SendIcon className="size-4" />
                <span>Send</span>
              </FlatButton>
            </form>
          </div>
        </section>

        {/* Thread side drawer */}
        {threadParent ? (
          <aside aria-label="Thread" className="flex min-h-140 flex-col justify-between rounded-2xl border border-border bg-surface p-4 lg:col-span-3">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h3 className="text-sm font-medium text-foreground">Thread</h3>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Close thread"
                onClick={() => setThreadParentId(null)}
              >
                <XIcon className="size-4" />
              </Button>
            </div>

            <div className="my-3 flex-1 space-y-3 overflow-y-auto">
              <div className="rounded-xl border border-border bg-background/60 p-3">
                <p className="text-xs font-medium text-foreground">
                  {threadParent.authorName}
                </p>
                <p className="mt-1 text-sm text-foreground/90">
                  {threadParent.body}
                </p>
              </div>
              {threadReplies.map((rep) => (
                <div
                  key={rep.id}
                  className="rounded-xl border border-border/60 bg-background/30 p-2.5"
                >
                  <p className="text-xs font-medium text-foreground">
                    {rep.authorName}
                  </p>
                  <p className="mt-1 text-xs text-foreground/90">{rep.body}</p>
                </div>
              ))}
            </div>

            <form
              onSubmit={(e) => void handleSend(e, threadParent.id)}
              className="flex gap-2 border-t border-border pt-3"
            >
              <Input
                aria-label="Reply in thread"
                value={threadDraft}
                onChange={(e) => setThreadDraft(e.target.value)}
                placeholder={sendLocked ? "This workspace is read-only." : "Reply in thread…"}
                disabled={sending || sendLocked}
              />
              <FlatButton
                flat type="submit" size="sm" inert={!threadDraft.trim() || sending} disabledReason={sendLocked ? lockReason : undefined}>
                Reply
              </FlatButton>
            </form>
          </aside>
        ) : null}
      </div>

      {/* Create channel modal (owner/PM only) */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create channel</DialogTitle>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreateChannel(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="new-channel-kind" className="text-xs font-medium text-muted-foreground">
                Channel type
              </label>
              <select
                id="new-channel-kind"
                value={newChannelKind}
                onChange={(e) =>
                  setNewChannelKind(e.target.value as "workspace" | "project")
                }
                className="w-full rounded-lg border border-control bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="workspace">General / Workspace</option>
                <option value="project">Project</option>
              </select>
            </div>
            {newChannelKind === "project" ? (
              <div className="space-y-1.5">
                <label htmlFor="new-channel-project" className="text-xs font-medium text-muted-foreground">
                  Project
                </label>
                <select
                  id="new-channel-project"
                  value={newChannelProjectId}
                  onChange={(e) => setNewChannelProjectId(e.target.value)}
                  className="w-full rounded-lg border border-control bg-background px-3 py-2 text-sm text-foreground"
                >
                  <option value="">Select project…</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {projectsCut ? <p className="text-xs text-muted-foreground">{PROJECTS_CUT}</p> : null}
              </div>
            ) : null}
            <div className="space-y-1.5">
              <label htmlFor="new-channel-name" className="text-xs font-medium text-muted-foreground">
                Channel name
              </label>
              <Input
                id="new-channel-name"
                value={newChannelName}
                onChange={(e) => setNewChannelName(e.target.value)}
                placeholder="e.g. color-grading"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!newChannelName.trim()}>
                Create
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </AppStudioFrame>
  );
}
