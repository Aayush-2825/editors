"use client";

import * as React from "react";
import Link from "next/link";
import {
  AtSignIcon,
  CheckIcon,
  Edit2Icon,
  HashIcon,
  Link2Icon,
  MessageSquareIcon,
  PaperclipIcon,
  PinIcon,
  PlusIcon,
  ReplyIcon,
  SendIcon,
  SmilePlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { io, type Socket } from "socket.io-client";
import {
  CHAT_REACTION_EMOJIS,
  canManageChannels,
  canModerateMessage,
  canPinMessages,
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
import {
  api,
  ApiClientError,
  type WorkspaceCurrentResponse,
  type WorkspaceMemberRow,
  type WorkspaceProjectRow,
} from "@/lib/api-client";

type ChatChannel = Awaited<ReturnType<typeof api.listChannels>>["channels"][number];
type ChatMessage = Awaited<
  ReturnType<typeof api.listChannelMessages>
>["messages"][number];

function getRealtimeOrigin(): string {
  if (typeof window === "undefined") return "http://localhost:4001";
  const envUrl = process.env.NEXT_PUBLIC_REALTIME_URL;
  if (envUrl) return envUrl;
  return `${window.location.protocol}//${window.location.hostname}:4001`;
}

export default function ChatPage() {
  const [current, setCurrent] = React.useState<WorkspaceCurrentResponse | null>(null);
  const [channels, setChannels] = React.useState<ChatChannel[]>([]);
  const [members, setMembers] = React.useState<WorkspaceMemberRow[]>([]);
  const [projects, setProjects] = React.useState<WorkspaceProjectRow[]>([]);
  const [activeChannelId, setActiveChannelId] = React.useState<string>("");
  const [messages, setMessages] = React.useState<ChatMessage[]>([]);
  const [onlineUserIds, setOnlineUserIds] = React.useState<string[]>([]);
  const [typingUsers, setTypingUsers] = React.useState<string[]>([]);
  const [draft, setDraft] = React.useState("");
  const [dmUserId, setDmUserId] = React.useState("");
  const [loading, setLoading] = React.useState(true);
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

  const socketRef = React.useRef<Socket | null>(null);

  const refreshChannels = React.useCallback(async () => {
    const chRes = await api.listChannels();
    setChannels(chRes.channels);
  }, []);

  const refreshMessages = React.useCallback(async (channelId: string) => {
    const res = await api.listChannelMessages(channelId);
    setMessages(res.messages);
  }, []);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [ws, chRes, memRes, projRes] = await Promise.all([
          api.getCurrentWorkspace(),
          api.listChannels(),
          api.listMembers().catch(() => ({ members: [] })),
          api.listProjects().catch(() => ({ projects: [] })),
        ]);
        if (!active) return;
        setCurrent(ws);
        setChannels(chRes.channels);
        setMembers(memRes.members);
        setProjects(projRes.projects);
        if (chRes.channels[0]) {
          setActiveChannelId((prev) => prev || chRes.channels[0]!.id);
        }
      } catch (err) {
        if (active) {
          toast.error(err instanceof ApiClientError ? err.message : "Could not load chat.");
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  React.useEffect(() => {
    if (!current) return;
    const socket = io(getRealtimeOrigin(), {
      path: "/socket.io",
      withCredentials: true,
      auth: { workspaceSlug: current.workspace.slug },
    });
    socketRef.current = socket;

    socket.on("presence:update", (payload: { onlineUserIds?: string[] }) => {
      if (Array.isArray(payload?.onlineUserIds)) {
        setOnlineUserIds(payload.onlineUserIds);
      }
    });

    socket.on(
      "chat:typing",
      (payload: { channelId: string; userName: string; isTyping: boolean }) => {
        if (payload.channelId !== activeChannelId) return;
        setTypingUsers((prev) =>
          payload.isTyping
            ? Array.from(new Set([...prev, payload.userName]))
            : prev.filter((n) => n !== payload.userName),
        );
      },
    );

    socket.on(
      "chat:message",
      (payload: { channelId: string; message: ChatMessage }) => {
        if (payload?.message?.channelId) {
          setMessages((prev) =>
            prev.some((m) => m.id === payload.message.id)
              ? prev
              : [...prev, payload.message],
          );
        }
      },
    );

    socket.on("chat:refresh", (payload: { channelId: string }) => {
      if (payload?.channelId && payload.channelId === activeChannelId) {
        void refreshMessages(payload.channelId);
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [current, activeChannelId, refreshMessages]);

  React.useEffect(() => {
    if (!activeChannelId) return;
    let active = true;
    api
      .listChannelMessages(activeChannelId)
      .then((res) => {
        if (!active) return;
        setThreadParentId(null);
        setShowPinnedOnly(false);
        setTypingUsers([]);
        setMessages(res.messages);
      })
      .catch(() => undefined);

    socketRef.current?.emit("channel:join", activeChannelId);
    return () => {
      active = false;
    };
  }, [activeChannelId]);

  const role = current?.actor.role ?? null;
  const isPlatformAdmin = Boolean(current?.actor.isPlatformAdmin);
  const canCreateCh = canManageChannels(role, isPlatformAdmin);
  const canPin = canPinMessages(role, isPlatformAdmin);

  const handleDraftChange = (val: string) => {
    setDraft(val);
    const match = val.match(/@([a-zA-Z0-9_]*)$/);
    setMentionQuery(match ? match[1]!.toLowerCase() : null);
    if (activeChannelId) {
      socketRef.current?.emit("chat:typing", {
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
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message],
      );
      socketRef.current?.emit("chat:message", {
        channelId: activeChannelId,
        message: res.message,
      });
      socketRef.current?.emit("chat:typing", {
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
      toast.error(err instanceof ApiClientError ? err.message : "Could not send.");
    } finally {
      setSending(false);
    }
  };

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChannelName.trim()) return;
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
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Failed to create channel.");
    }
  };

  const handleStartDm = async () => {
    if (!dmUserId) return;
    try {
      const res = await api.createDm(dmUserId);
      await refreshChannels();
      setActiveChannelId(res.channel.id);
      setDmUserId("");
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "DM blocked by policy.");
    }
  };

  const handleToggleReaction = async (messageId: string, emoji: string) => {
    try {
      await api.toggleMessageReaction(messageId, emoji);
      setReactPickerMsgId(null);
      if (activeChannelId) {
        await refreshMessages(activeChannelId);
        socketRef.current?.emit("chat:refresh", { channelId: activeChannelId });
      }
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Reaction failed.");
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
        socketRef.current?.emit("chat:refresh", { channelId: activeChannelId });
      }
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Could not edit message.");
    }
  };

  const handleDeleteMessage = async (messageId: string) => {
    try {
      await api.deleteChatMessage(messageId);
      if (activeChannelId) {
        await refreshMessages(activeChannelId);
        socketRef.current?.emit("chat:refresh", { channelId: activeChannelId });
      }
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Could not delete message.");
    }
  };

  const handleTogglePin = async (msg: ChatMessage) => {
    try {
      await api.pinChatMessage(msg.id, !msg.isPinned);
      if (activeChannelId) {
        await refreshMessages(activeChannelId);
        socketRef.current?.emit("chat:refresh", { channelId: activeChannelId });
      }
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Could not update pin.");
    }
  };

  const activeChannel = channels.find((c) => c.id === activeChannelId);
  const workspaceChannels = channels.filter((c) => c.kind === "workspace");
  const projectChannels = channels.filter((c) => c.kind === "project");
  const dmChannels = channels.filter((c) => c.kind === "dm");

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
        {/* Discord-style grouped channel sidebar */}
        <aside className="flex flex-col gap-4 rounded-2xl border border-border bg-[#141417] p-4 lg:col-span-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-foreground">Channels</h2>
            <div className="flex items-center gap-1.5">
              <Badge variant="secondary">{channels.length}</Badge>
              {canCreateCh ? (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Create channel"
                  onClick={() => setCreateOpen(true)}
                >
                  <PlusIcon className="size-4" />
                </Button>
              ) : null}
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <p className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                General
              </p>
              <div className="space-y-1">
                {workspaceChannels.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setActiveChannelId(c.id)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
                      c.id === activeChannelId
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
                    }`}
                  >
                    <HashIcon className="size-3.5 shrink-0" />
                    <span className="truncate">{c.name}</span>
                  </button>
                ))}
              </div>
            </div>

            {projectChannels.length > 0 ? (
              <div>
                <p className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  Projects
                </p>
                <div className="space-y-1">
                  {projectChannels.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setActiveChannelId(c.id)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
                        c.id === activeChannelId
                          ? "bg-secondary text-foreground"
                          : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
                      }`}
                    >
                      <HashIcon className="size-3.5 shrink-0" />
                      <span className="truncate">{c.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <p className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                Direct Messages
              </p>
              <div className="space-y-1">
                {dmChannels.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setActiveChannelId(c.id)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
                      c.id === activeChannelId
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
                    }`}
                  >
                    <AtSignIcon className="size-3.5 shrink-0" />
                    <span className="truncate">{c.name}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="border-t border-border pt-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">
              Start DM ({onlineUserIds.length} online)
            </p>
            <div className="flex gap-2">
              <select
                value={dmUserId}
                onChange={(e) => setDmUserId(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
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
              <Button
                size="sm"
                variant="outline"
                onClick={handleStartDm}
                disabled={!dmUserId}
              >
                DM
              </Button>
            </div>
          </div>
        </aside>

        {/* Main channel feed */}
        <section
          className={`flex min-h-[560px] flex-col justify-between rounded-2xl border border-border bg-[#141417] p-4 ${
            threadParent ? "lg:col-span-6" : "lg:col-span-9"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <div className="flex items-center gap-2">
              {activeChannel?.kind === "dm" ? (
                <AtSignIcon className="size-4 text-muted-foreground" />
              ) : (
                <HashIcon className="size-4 text-muted-foreground" />
              )}
              <h3 className="text-sm font-medium text-foreground">
                {activeChannel?.name ?? "Select a channel"}
              </h3>
              {activeChannel?.description ? (
                <span className="hidden text-xs text-muted-foreground sm:inline">
                  — {activeChannel.description}
                </span>
              ) : null}
            </div>
            <Button
              size="sm"
              variant={showPinnedOnly ? "brand" : "ghost"}
              onClick={() => setShowPinnedOnly((p) => !p)}
              disabled={pinnedCount === 0}
            >
              <PinIcon className="size-3.5" />
              <span>Pinned ({pinnedCount})</span>
            </Button>
          </div>

          <div className="my-4 flex-1 space-y-3 overflow-y-auto pr-1">
            {loading ? (
              <p className="text-sm text-muted-foreground">Loading messages…</p>
            ) : displayedMessages.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">
                {showPinnedOnly
                  ? "No pinned messages in this channel."
                  : "No messages yet. Start the conversation below."}
              </p>
            ) : (
              displayedMessages.map((msg) => {
                const isAuthor = msg.authorUserId === current?.actor.userId;
                const canDelete = canModerateMessage(role, isPlatformAdmin, isAuthor);
                return (
                  <div
                    key={msg.id}
                    className={`group rounded-xl border p-3 transition-colors ${
                      msg.isPinned
                        ? "border-amber-500/30 bg-amber-500/5"
                        : "border-border/60 bg-background/40 hover:bg-background/70"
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
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {new Date(msg.createdAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                        {msg.editedAt ? (
                          <span className="text-[10px] text-muted-foreground">
                            (edited)
                          </span>
                        ) : null}
                        {msg.isPinned ? (
                          <Badge variant="secondary">Pinned</Badge>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Add reaction"
                          onClick={() =>
                            setReactPickerMsgId((cur) =>
                              cur === msg.id ? null : msg.id,
                            )
                          }
                        >
                          <SmilePlusIcon className="size-3.5" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Reply in thread"
                          onClick={() => setThreadParentId(msg.id)}
                        >
                          <ReplyIcon className="size-3.5" />
                        </Button>
                        {canPin ? (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={msg.isPinned ? "Unpin message" : "Pin message"}
                            onClick={() => void handleTogglePin(msg)}
                          >
                            <PinIcon className="size-3.5" />
                          </Button>
                        ) : null}
                        {isAuthor ? (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label="Edit message"
                            onClick={() => {
                              setEditingId(msg.id);
                              setEditingBody(msg.body);
                            }}
                          >
                            <Edit2Icon className="size-3.5" />
                          </Button>
                        ) : null}
                        {canDelete ? (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label="Delete message"
                            onClick={() => void handleDeleteMessage(msg.id)}
                          >
                            <Trash2Icon className="size-3.5" />
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {editingId === msg.id ? (
                      <div className="mt-2 flex gap-2">
                        <Input
                          value={editingBody}
                          onChange={(e) => setEditingBody(e.target.value)}
                          className="h-8 text-sm"
                        />
                        <Button
                          size="sm"
                          onClick={() => void handleSaveEdit(msg.id)}
                        >
                          <CheckIcon className="size-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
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
                            onClick={() => void handleToggleReaction(msg.id, r.emoji)}
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors ${
                              r.reactedByMe
                                ? "border-amber-500/60 bg-amber-500/15 text-foreground"
                                : "border-border bg-background text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            <span>{r.emoji}</span>
                            <span className="font-mono text-[11px]">{r.count}</span>
                          </button>
                        ))}
                        {msg.replyCount > 0 ? (
                          <button
                            type="button"
                            onClick={() => setThreadParentId(msg.id)}
                            className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-[#FACC15] hover:bg-secondary/50"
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
              <div className="absolute bottom-full left-0 z-20 mb-2 w-64 rounded-xl border border-border bg-[#141417] p-1 shadow-xl">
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
                  className="max-w-[160px] rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-foreground"
                >
                  <option value="">
                    <PaperclipIcon className="inline size-3" /> Attach project
                  </option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              ) : null}
              <Input
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value)}
                placeholder="Write a message… (use @ to mention teammates)"
                disabled={!activeChannelId || sending}
                className="min-w-0 flex-1"
              />
              <Button
                type="submit"
                disabled={!activeChannelId || !draft.trim() || sending}
              >
                <SendIcon className="size-4" />
                <span>Send</span>
              </Button>
            </form>
          </div>
        </section>

        {/* Thread side drawer */}
        {threadParent ? (
          <aside className="flex min-h-[560px] flex-col justify-between rounded-2xl border border-border bg-[#141417] p-4 lg:col-span-3">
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
                value={threadDraft}
                onChange={(e) => setThreadDraft(e.target.value)}
                placeholder="Reply in thread…"
                disabled={sending}
              />
              <Button type="submit" size="sm" disabled={!threadDraft.trim() || sending}>
                Reply
              </Button>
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
              <label className="text-xs font-medium text-muted-foreground">
                Channel type
              </label>
              <select
                value={newChannelKind}
                onChange={(e) =>
                  setNewChannelKind(e.target.value as "workspace" | "project")
                }
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="workspace">General / Workspace</option>
                <option value="project">Project</option>
              </select>
            </div>
            {newChannelKind === "project" ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  Project
                </label>
                <select
                  value={newChannelProjectId}
                  onChange={(e) => setNewChannelProjectId(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                >
                  <option value="">Select project…</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                Channel name
              </label>
              <Input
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
