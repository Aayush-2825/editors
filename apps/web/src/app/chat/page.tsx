"use client";

import * as React from "react";
import { HashIcon, LockIcon, MessageSquareIcon, PlusIcon, SendIcon } from "lucide-react";
import { io, type Socket } from "socket.io-client";
import { canManageProjectsAndWorkflow } from "@repo/shared";
import {
  Button,
  Input,
  RenderBar,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import {
  api,
  ApiClientError,
  type WorkspaceCurrentResponse,
  type WorkspaceMemberRow,
} from "@/lib/api-client";

interface ChatChannel {
  id: string;
  kind: "workspace" | "project" | "dm";
  name: string;
  projectId: string | null;
}

interface ChatMessage {
  id: string;
  channelId: string;
  authorUserId: string;
  authorName: string;
  threadParentId: string | null;
  body: string;
  createdAt: string;
}

export default function ChatPage() {
  const [current, setCurrent] = React.useState<WorkspaceCurrentResponse | null>(null);
  const [channels, setChannels] = React.useState<ChatChannel[]>([]);
  const [members, setMembers] = React.useState<WorkspaceMemberRow[]>([]);
  const [activeChannelId, setActiveChannelId] = React.useState<string>("");
  const [messages, setMessages] = React.useState<ChatMessage[]>([]);
  const [draft, setDraft] = React.useState("");
  const [newChannelName, setNewChannelName] = React.useState("");
  const [dmUserId, setDmUserId] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [sending, setSending] = React.useState(false);
  const socketRef = React.useRef<Socket | null>(null);

  const loadChannels = React.useCallback(async () => {
    const [ws, chRes, memRes] = await Promise.all([
      api.getCurrentWorkspace(),
      api.listChannels(),
      api.listMembers().catch(() => ({ members: [] })),
    ]);
    setCurrent(ws);
    setChannels(chRes.channels);
    setMembers(memRes.members);
    if (!activeChannelId && chRes.channels[0]) {
      setActiveChannelId(chRes.channels[0].id);
    }
  }, [activeChannelId]);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [ws, chRes, memRes] = await Promise.all([
          api.getCurrentWorkspace(),
          api.listChannels(),
          api.listMembers().catch(() => ({ members: [] })),
        ]);
        if (!active) return;
        setCurrent(ws);
        setChannels(chRes.channels);
        setMembers(memRes.members);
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
    if (!activeChannelId) return;
    let active = true;
    api
      .listChannelMessages(activeChannelId)
      .then((res) => {
        if (active) setMessages(res.messages);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeChannelId]);

  React.useEffect(() => {
    const slug = current?.workspace.slug;
    if (!slug) return;
    const rtUrl =
      process.env.NEXT_PUBLIC_REALTIME_URL ?? "http://localhost:4001";
    const socket = io(rtUrl, {
      path: "/socket.io",
      withCredentials: true,
      auth: { workspaceSlug: slug },
    });
    socketRef.current = socket;

    socket.on("chat:message", (payload: { channelId: string; message: ChatMessage }) => {
      if (payload.channelId === activeChannelId) {
        setMessages((prev) =>
          prev.some((m) => m.id === payload.message.id)
            ? prev
            : [...prev, payload.message],
        );
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [current?.workspace.slug, activeChannelId]);

  React.useEffect(() => {
    if (socketRef.current && activeChannelId) {
      socketRef.current.emit("channel:join", activeChannelId);
    }
  }, [activeChannelId]);

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChannelId || !draft.trim()) return;
    setSending(true);
    try {
      const res = await api.sendChannelMessage(activeChannelId, draft.trim());
      setMessages((prev) => [...prev, res.message]);
      socketRef.current?.emit("chat:message", {
        channelId: activeChannelId,
        message: res.message,
      });
      setDraft("");
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Could not send message.");
    } finally {
      setSending(false);
    }
  };

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChannelName.trim()) return;
    try {
      const res = await api.createChannel({
        kind: "workspace",
        name: newChannelName.trim(),
      });
      setNewChannelName("");
      await loadChannels();
      setActiveChannelId(res.channel.id);
      toast.success("Channel created.");
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Could not create channel.");
    }
  };

  const handleStartDm = async () => {
    if (!dmUserId) return;
    try {
      const res = await api.createDm(dmUserId);
      await loadChannels();
      setActiveChannelId(res.channel.id);
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "DM not permitted.");
    }
  };

  if (loading || !current) {
    return (
      <AppStudioFrame mode="tenant" workspaceName="Studio" pageTitle="Chat">
        <RenderBar label="Loading studio chat" />
      </AppStudioFrame>
    );
  }

  const isManager = canManageProjectsAndWorkflow(
    current.actor.role,
    current.actor.isPlatformAdmin,
  );
  const activeChannel = channels.find((c) => c.id === activeChannelId) ?? null;

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={current.workspace.name}
      workspaceStatus={current.workspace.status}
      pageTitle="Chat"
      isPlatformAdmin={current.actor.isPlatformAdmin}
      user={{
        name: current.actor.name,
        email: current.actor.email,
        role: current.actor.role ?? undefined,
      }}
    >
      <div className="grid gap-4 lg:grid-cols-12">
        <aside className="space-y-4 rounded-2xl border border-border bg-[#141417] p-4 sm:p-6 lg:col-span-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-medium text-foreground">Channels</h2>
            <span className="font-mono text-xs text-muted-foreground">
              {channels.length}
            </span>
          </div>

          <div className="space-y-1">
            {channels.map((ch) => (
              <button
                key={ch.id}
                type="button"
                onClick={() => setActiveChannelId(ch.id)}
                className={`flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                  ch.id === activeChannelId
                    ? "bg-[#1B1B1F] font-medium text-foreground"
                    : "text-muted-foreground hover:bg-[#1B1B1F]/60 hover:text-foreground"
                }`}
              >
                {ch.kind === "dm" ? (
                  <LockIcon className="size-3.5 shrink-0" />
                ) : (
                  <HashIcon className="size-3.5 shrink-0" />
                )}
                <span className="truncate">{ch.name}</span>
              </button>
            ))}
          </div>

          {isManager ? (
            <form onSubmit={handleCreateChannel} className="flex gap-2 pt-2">
              <Input
                value={newChannelName}
                onChange={(e) => setNewChannelName(e.target.value)}
                placeholder="New channel..."
                className="h-8 text-xs"
              />
              <Button type="submit" size="icon-sm" variant="outline" aria-label="Create channel">
                <PlusIcon className="size-3.5" />
              </Button>
            </form>
          ) : null}

          <div className="space-y-2 border-t border-border pt-4">
            <p className="text-xs font-medium text-muted-foreground">Direct message</p>
            <div className="flex gap-2">
              <Select value={dmUserId} onValueChange={setDmUserId}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="Choose teammate" />
                </SelectTrigger>
                <SelectContent>
                  {members
                    .filter(
                      (m) =>
                        m.userId !== current.actor.userId &&
                        m.role !== "client_reviewer",
                    )
                    .map((m) => (
                      <SelectItem key={m.userId} value={m.userId}>
                        {m.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <Button type="button" size="sm" variant="outline" onClick={handleStartDm}>
                DM
              </Button>
            </div>
          </div>
        </aside>

        <section className="flex min-h-[480px] flex-col justify-between rounded-2xl border border-border bg-[#141417] p-4 sm:p-6 lg:col-span-8">
          <div className="mb-4 flex items-center gap-2 border-b border-border pb-3">
            <MessageSquareIcon className="size-4 text-muted-foreground" />
            <h2 className="text-sm font-medium text-foreground">
              {activeChannel ? activeChannel.name : "Select a channel"}
            </h2>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto pr-1">
            {messages.length === 0 ? (
              <p className="py-12 text-center text-xs text-muted-foreground">
                No messages yet. Start the conversation below.
              </p>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className="rounded-xl bg-[#1B1B1F] px-3.5 py-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {msg.authorName}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {new Date(msg.createdAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-foreground/90">
                    {msg.body}
                  </p>
                </div>
              ))
            )}
          </div>

          <form onSubmit={handleSendMessage} className="mt-4 flex gap-2 border-t border-border pt-3">
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Write a message..."
              disabled={!activeChannelId || sending}
            />
            <Button
              type="submit"
              variant="brand"
              disabled={!activeChannelId || !draft.trim() || sending}
            >
              <SendIcon className="size-3.5" />
              Send
            </Button>
          </form>
        </section>
      </div>
    </AppStudioFrame>
  );
}
