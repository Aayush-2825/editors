"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  CheckCircle2Icon,
  FolderPlusIcon,
  HistoryIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  SaveIcon,
} from "lucide-react";
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import {
  canApproveScript,
  canConvertScriptToProject,
  canEditScript,
} from "@repo/shared";
import { Badge, Button, Input, toast } from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import {
  api,
  ApiClientError,
  type WorkspaceCurrentResponse,
} from "@/lib/api-client";

type ScriptDetail = Awaited<ReturnType<typeof api.getScript>>;

function getRealtimeWsOrigin(): string {
  if (typeof window === "undefined") return "ws://localhost:4001";
  const envUrl = process.env.NEXT_PUBLIC_REALTIME_URL;
  if (envUrl) return envUrl.replace(/^http/, "ws");
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.hostname}:4001`;
}

export default function ScriptEditorPage() {
  const params = useParams<{ scriptId: string }>();
  const router = useRouter();
  const scriptId = params?.scriptId ?? "";

  const [current, setCurrent] = React.useState<WorkspaceCurrentResponse | null>(null);
  const [detail, setDetail] = React.useState<ScriptDetail | null>(null);
  const [content, setContent] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [versionLabel, setVersionLabel] = React.useState("");
  const [commentBody, setCommentBody] = React.useState("");
  const [yjsConnected, setYjsConnected] = React.useState(false);

  const ydocRef = React.useRef<Y.Doc | null>(null);

  const loadDetail = React.useCallback(async () => {
    if (!scriptId) return;
    const [ws, det] = await Promise.all([
      api.getCurrentWorkspace(),
      api.getScript(scriptId),
    ]);
    setCurrent(ws);
    setDetail(det);
    setContent(det.script.plainText ?? "");
  }, [scriptId]);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        await loadDetail();
      } catch (err) {
        if (active) {
          toast.error(err instanceof ApiClientError ? err.message : "Could not load script.");
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [loadDetail]);

  React.useEffect(() => {
    if (!scriptId || !detail) return;
    const ydoc = new Y.Doc();
    ydocRef.current = ydoc;
    const ytext = ydoc.getText("script");

    if (detail.script.yjsState) {
      try {
        const bin = Uint8Array.from(atob(detail.script.yjsState), (c) =>
          c.charCodeAt(0),
        );
        Y.applyUpdate(ydoc, bin);
        const synced = ytext.toString();
        if (synced) {
          queueMicrotask(() => setContent(synced));
        }
      } catch {
        // Fallback to plainText
      }
    }

    const provider = new HocuspocusProvider({
      url: `${getRealtimeWsOrigin()}/yjs`,
      name: `script:${scriptId}`,
      document: ydoc,
      onConnect: () => setYjsConnected(true),
      onDisconnect: () => setYjsConnected(false),
    });

    const observer = () => {
      setContent(ytext.toString());
    };
    ytext.observe(observer);

    return () => {
      ytext.unobserve(observer);
      provider.destroy();
      ydoc.destroy();
      ydocRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptId, Boolean(detail)]);

  const role = current?.actor.role ?? null;
  const isPlatformAdmin = Boolean(current?.actor.isPlatformAdmin);
  const editable = canEditScript(role, isPlatformAdmin);
  const approvable = canApproveScript(role, isPlatformAdmin);
  const convertible = canConvertScriptToProject(role, isPlatformAdmin);

  const handleContentChange = (next: string) => {
    setContent(next);
    const ydoc = ydocRef.current;
    if (ydoc && editable) {
      const ytext = ydoc.getText("script");
      ydoc.transact(() => {
        ytext.delete(0, ytext.length);
        ytext.insert(0, next);
      });
    }
  };

  const handleSave = async () => {
    if (!scriptId || !editable) return;
    setSaving(true);
    try {
      const ydoc = ydocRef.current;
      let yjsState: string | undefined;
      if (ydoc) {
        const bytes = Y.encodeStateAsUpdate(ydoc);
        yjsState = btoa(String.fromCharCode(...bytes));
      }
      await api.updateScript(scriptId, { plainText: content, yjsState });
      await loadDetail();
      toast.success("Script saved.");
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  };

  const handleCreateVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!versionLabel.trim()) return;
    try {
      await api.createScriptVersion(scriptId, versionLabel.trim(), "manual");
      setVersionLabel("");
      await loadDetail();
      toast.success("Snapshot saved.");
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Snapshot failed.");
    }
  };

  const handleRestoreVersion = async (versionId: string) => {
    try {
      await api.restoreScriptVersion(scriptId, versionId);
      await loadDetail();
      toast.success("Version restored.");
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Restore failed.");
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentBody.trim()) return;
    try {
      await api.createScriptComment(scriptId, "main-script", commentBody.trim());
      setCommentBody("");
      await loadDetail();
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Comment failed.");
    }
  };

  const handleResolveComment = async (commentId: string) => {
    try {
      await api.resolveScriptComment(scriptId, commentId);
      await loadDetail();
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Resolve failed.");
    }
  };

  const handleApprove = async (decision: "approved" | "changes_requested") => {
    try {
      await api.approveScript(scriptId, decision);
      await loadDetail();
      toast.success(
        decision === "approved" ? "Script approved." : "Changes requested.",
      );
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Approval failed.");
    }
  };

  const handleConvertToProject = async () => {
    if (!detail) return;
    try {
      const sectionTitles = content
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.startsWith("#"))
        .map((l) => l.replace(/^#+\s*/, ""))
        .slice(0, 10);

      const res = await api.convertScriptToProject(scriptId, {
        projectName: detail.script.title,
        idempotencyKey: `convert-${scriptId}-${Date.now()}`,
        sectionTitles: sectionTitles.length > 0 ? sectionTitles : undefined,
      });
      toast.success(
        `Project "${res.project.name}" created with ${res.tasksCreated} task(s).`,
      );
      router.push(`/projects/${encodeURIComponent(res.project.id)}`);
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Conversion failed.");
    }
  };

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={current?.workspace.name ?? "Studio"}
      workspaceStatus={current?.workspace.status}
      breadcrumbs={[
        { label: "Scripts", href: "/scripts" },
        { label: detail?.script.title ?? "Script" },
      ]}
      pageTitle={detail?.script.title ?? "Script"}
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
      headerActions={
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={yjsConnected ? "success" : "secondary"}>
            {yjsConnected ? "Live Yjs" : "Syncing"}
          </Badge>
          {editable ? (
            <Button size="sm" variant="outline" onClick={handleSave} disabled={saving}>
              <SaveIcon className="size-3.5" />
              <span>Save</span>
            </Button>
          ) : null}
          {approvable ? (
            <Button
              size="sm"
              variant="brand"
              onClick={() => void handleApprove("approved")}
            >
              <CheckCircle2Icon className="size-3.5" />
              <span>Approve</span>
            </Button>
          ) : null}
          {convertible && !detail?.script.convertedProjectId ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleConvertToProject()}
            >
              <FolderPlusIcon className="size-3.5" />
              <span>Convert to Project</span>
            </Button>
          ) : null}
        </div>
      }
    >
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading script…</p>
      ) : !detail ? (
        <p className="text-sm text-muted-foreground">Script not found.</p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Collaborative Editor */}
          <section className="space-y-4 rounded-2xl border border-border bg-[#141417] p-6 lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <Badge
                  variant={
                    detail.script.approvalStatus === "approved" ? "success" : "secondary"
                  }
                >
                  {detail.script.approvalStatus}
                </Badge>
                <Badge variant="secondary">{detail.script.visibility}</Badge>
              </div>
              {detail.script.convertedProjectId ? (
                <Link
                  href={`/projects/${encodeURIComponent(detail.script.convertedProjectId)}`}
                  className="text-xs font-medium text-[#FACC15] hover:underline"
                >
                  Open converted project →
                </Link>
              ) : null}
            </div>

            <textarea
              value={content}
              onChange={(e) => handleContentChange(e.target.value)}
              readOnly={!editable}
              placeholder="Write your script here. Use # Headings for sections that become project tasks on conversion…"
              className="min-h-[420px] w-full rounded-xl border border-border bg-background/70 p-4 font-sans text-sm leading-relaxed text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </section>

          {/* Versions & Block Comments */}
          <aside className="space-y-6 lg:col-span-4">
            <div className="rounded-2xl border border-border bg-[#141417] p-4 space-y-3">
              <div className="flex items-center gap-2">
                <HistoryIcon className="size-4 text-muted-foreground" />
                <h3 className="text-sm font-medium text-foreground">
                  Version History ({detail.versions.length})
                </h3>
              </div>
              {editable ? (
                <form
                  onSubmit={(e) => void handleCreateVersion(e)}
                  className="flex gap-2"
                >
                  <Input
                    value={versionLabel}
                    onChange={(e) => setVersionLabel(e.target.value)}
                    placeholder="Snapshot label…"
                    className="h-8 text-xs"
                  />
                  <Button type="submit" size="sm" disabled={!versionLabel.trim()}>
                    Save
                  </Button>
                </form>
              ) : null}
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {detail.versions.map((v) => (
                  <div
                    key={v.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-xs"
                  >
                    <div>
                      <p className="font-medium text-foreground">
                        v{v.versionNumber} · {v.label}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {new Date(v.createdAt).toLocaleString()}
                      </p>
                    </div>
                    {editable ? (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Restore version"
                        onClick={() => void handleRestoreVersion(v.id)}
                      >
                        <RotateCcwIcon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border border-border bg-[#141417] p-4 space-y-3">
              <div className="flex items-center gap-2">
                <MessageSquareIcon className="size-4 text-muted-foreground" />
                <h3 className="text-sm font-medium text-foreground">
                  Script Comments ({detail.comments.length})
                </h3>
              </div>
              <form
                onSubmit={(e) => void handleAddComment(e)}
                className="flex gap-2"
              >
                <Input
                  value={commentBody}
                  onChange={(e) => setCommentBody(e.target.value)}
                  placeholder="Add comment…"
                  className="h-8 text-xs"
                />
                <Button type="submit" size="sm" disabled={!commentBody.trim()}>
                  Post
                </Button>
              </form>
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {detail.comments.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-lg border border-border/60 bg-background/40 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-foreground">
                        {c.authorName}
                      </span>
                      {!c.resolvedAt ? (
                        <button
                          type="button"
                          onClick={() => void handleResolveComment(c.id)}
                          className="text-[11px] text-[#FACC15] hover:underline"
                        >
                          Resolve
                        </button>
                      ) : (
                        <span className="text-[11px] text-emerald-400">
                          Resolved
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-foreground/90">{c.body}</p>
                  </div>
                ))}
              </div>
            </div>
          </aside>
        </div>
      )}
    </AppStudioFrame>
  );
}
