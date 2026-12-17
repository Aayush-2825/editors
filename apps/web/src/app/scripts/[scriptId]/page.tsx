"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  CheckCircle2Icon,
  FolderPlusIcon,
  HistoryIcon,
  MessageSquareIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  RotateCcwIcon,
  SaveIcon,
  SparklesIcon,
} from "lucide-react";
import {
  type ScriptVisibility,
} from "@repo/shared";
import { Badge, Button, Input, Skeleton, toast } from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import {
  api,
  ApiClientError,
  type WorkspaceCurrentResponse,
} from "@/lib/api-client";
import { locked, offers } from "@/lib/perm";

const ScriptBlockNoteEditor = dynamic(
  () =>
    import("@/components/scripts/script-blocknote-editor").then(
      (m) => m.ScriptBlockNoteEditor,
    ),
  {
    ssr: false,
    loading: () => <Skeleton className="h-[520px] w-full rounded-2xl" />,
  },
);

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
  const [titleDraft, setTitleDraft] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [versionLabel, setVersionLabel] = React.useState("");
  const [commentBody, setCommentBody] = React.useState("");
  const [selectedBlockId, setSelectedBlockId] = React.useState("main-script");
  const [commentFilter, setCommentFilter] = React.useState<"all" | "block">("all");
  const [inspectorTab, setInspectorTab] = React.useState<"comments" | "versions">(
    "comments",
  );
  const [inspectorOpen, setInspectorOpen] = React.useState(true);
  const [yjsConnected, setYjsConnected] = React.useState(false);

  const snapshotGetterRef = React.useRef<
    | (() => {
        plainText: string;
        yjsState: string;
        sectionTitles: string[];
      })
    | null
  >(null);

  const loadDetail = React.useCallback(async () => {
    if (!scriptId) return;
    const [ws, det] = await Promise.all([
      api.getCurrentWorkspace(),
      api.getScript(scriptId),
    ]);
    setCurrent(ws);
    setDetail(det);
    setTitleDraft(det.script.title);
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

  const perm = detail?._perm;
  const editable = Boolean(perm?.actions.includes("write_script"));
  const commentLocked = locked(perm, "comment_script");

  // 5-minute automatic immutable version snapshot per ROADMAP.md
  React.useEffect(() => {
    if (!scriptId || !editable) return;
    const timer = setInterval(() => {
      const snap = snapshotGetterRef.current?.();
      if (!snap) return;
      void api
        .updateScript(scriptId, {
          plainText: snap.plainText,
          yjsState: snap.yjsState,
        })
        .then(() =>
          api.createScriptVersion(
            scriptId,
            `Auto-save ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
            "auto",
          ),
        )
        .then(() => loadDetail())
        .catch(() => undefined);
    }, 300_000);
    return () => clearInterval(timer);
  }, [scriptId, editable, loadDetail]);

  const handleSave = async () => {
    if (!scriptId || !editable) return;
    setSaving(true);
    try {
      const snap = snapshotGetterRef.current?.();
      await api.updateScript(scriptId, {
        title: titleDraft.trim() || undefined,
        plainText: snap?.plainText,
        yjsState: snap?.yjsState,
      });
      await loadDetail();
      toast.success("Script saved.");
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  };

  const handleVisibilityChange = async (next: ScriptVisibility) => {
    if (!scriptId || !editable) return;
    try {
      await api.updateScript(scriptId, { visibility: next });
      await loadDetail();
      toast.success(`Visibility set to ${next}.`);
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Could not update visibility.");
    }
  };

  const handleCreateVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!versionLabel.trim()) return;
    try {
      const snap = snapshotGetterRef.current?.();
      if (snap) {
        await api.updateScript(scriptId, {
          plainText: snap.plainText,
          yjsState: snap.yjsState,
        });
      }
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
      await api.createScriptComment(scriptId, selectedBlockId, commentBody.trim());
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
      const snap = snapshotGetterRef.current?.();
      const res = await api.convertScriptToProject(scriptId, {
        projectName: titleDraft.trim() || detail.script.title,
        idempotencyKey: `convert-${scriptId}-${Date.now()}`,
        sectionTitles:
          snap && snap.sectionTitles.length > 0 ? snap.sectionTitles : undefined,
      });
      toast.success(
        `Project "${res.project.name}" created with ${res.tasksCreated} task(s).`,
      );
      router.push(`/projects/${encodeURIComponent(res.project.id)}`);
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Conversion failed.");
    }
  };

  const visibleComments =
    detail?.comments.filter((c) =>
      commentFilter === "block" ? c.blockId === selectedBlockId : true,
    ) ?? [];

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
          {offers(perm, "write_script") ? (
            <Button size="sm" variant="outline" onClick={handleSave} disabled={saving || !editable}>
              <SaveIcon className="size-3.5" />
              <span>Save</span>
            </Button>
          ) : null}
          {offers(perm, "approve_script") ? (
            <Button
              size="sm"
              variant="brand"
              disabled={locked(perm, "approve_script")}
              onClick={() => void handleApprove("approved")}
            >
              <CheckCircle2Icon className="size-3.5" />
              <span>Approve</span>
            </Button>
          ) : null}
          {offers(perm, "manage_projects") && !detail?.script.convertedProjectId ? (
            <Button
              size="sm"
              variant="outline"
              disabled={locked(perm, "manage_projects")}
              onClick={() => void handleConvertToProject()}
            >
              <FolderPlusIcon className="size-3.5" />
              <span>Convert to Project</span>
            </Button>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Toggle inspector"
            onClick={() => setInspectorOpen((o) => !o)}
          >
            {inspectorOpen ? (
              <PanelRightCloseIcon className="size-4" />
            ) : (
              <PanelRightOpenIcon className="size-4" />
            )}
          </Button>
        </div>
      }
    >
      {loading ? (
        <div className="space-y-4">
          <Skeleton className="h-16 w-full rounded-2xl" />
          <Skeleton className="h-[520px] w-full rounded-2xl" />
        </div>
      ) : !detail ? (
        <p className="text-sm text-muted-foreground">Script not found.</p>
      ) : (
        <div className="space-y-4">
          {/* Studio Document Header Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-[#141417] px-5 py-3.5">
            <div className="flex min-w-0 basis-full items-center gap-3 sm:basis-auto sm:flex-1">
              {editable ? (
                <Input
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  className="h-9 max-w-md border-transparent bg-transparent px-2 text-lg font-semibold text-foreground hover:border-border focus:border-border focus:bg-background/60"
                />
              ) : (
                <h1 className="truncate text-lg font-semibold text-foreground">
                  {detail.script.title}
                </h1>
              )}
              <Badge
                variant={
                  detail.script.approvalStatus === "approved" ? "success" : "secondary"
                }
              >
                {detail.script.approvalStatus}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <SparklesIcon className="size-3.5 text-[#FACC15]" />
                <span>Type</span>
                <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px]">
                  /
                </kbd>
                <span>for blocks</span>
              </span>

              {editable ? (
                <select
                  aria-label="Script visibility"
                  value={detail.script.visibility}
                  onChange={(e) =>
                    void handleVisibilityChange(e.target.value as ScriptVisibility)
                  }
                  className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground"
                >
                  <option value="workspace">Workspace</option>
                  <option value="project">Project</option>
                  <option value="restricted">Restricted</option>
                </select>
              ) : (
                <Badge variant="secondary">{detail.script.visibility}</Badge>
              )}

              {detail.script.convertedProjectId ? (
                <Link
                  href={`/projects/${encodeURIComponent(detail.script.convertedProjectId)}`}
                  className="font-medium text-[#FACC15] hover:underline"
                >
                  Open project →
                </Link>
              ) : null}
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            {/* BlockNote Collaborative Surface */}
            <section className={inspectorOpen ? "lg:col-span-8" : "lg:col-span-12"}>
              <ScriptBlockNoteEditor
                scriptId={scriptId}
                initialYjsState={detail.script.yjsState}
                initialPlainText={detail.script.plainText}
                editable={editable}
                userName={current?.actor.name ?? "Studio Member"}
                realtimeWsOrigin={getRealtimeWsOrigin()}
                onConnectionChange={setYjsConnected}
                onSelectedBlockChange={setSelectedBlockId}
                onSnapshotReady={(getter) => {
                  snapshotGetterRef.current = getter;
                }}
              />
            </section>

            {/* Collapsible Inspector: Block Comments & Version History */}
            {inspectorOpen ? (
              <aside className="space-y-4 lg:col-span-4">
                <div className="rounded-2xl border border-border bg-[#141417] p-4 space-y-4">
                  <div className="flex gap-2 border-b border-border pb-3">
                    <button
                      type="button"
                      onClick={() => setInspectorTab("comments")}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                        inspectorTab === "comments"
                          ? "bg-secondary text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <MessageSquareIcon className="size-3.5" />
                      <span>Comments ({detail.comments.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setInspectorTab("versions")}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                        inspectorTab === "versions"
                          ? "bg-secondary text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <HistoryIcon className="size-3.5" />
                      <span>Versions ({detail.versions.length})</span>
                    </button>
                  </div>

                  {inspectorTab === "comments" ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>
                          Anchored to block{" "}
                          <code className="rounded bg-background px-1 py-0.5 font-mono text-foreground">
                            {selectedBlockId.slice(0, 8)}
                          </code>
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setCommentFilter((f) => (f === "all" ? "block" : "all"))
                          }
                          className="text-[#FACC15] hover:underline"
                        >
                          {commentFilter === "all" ? "Show block only" : "Show all"}
                        </button>
                      </div>

                      <form
                        onSubmit={(e) => void handleAddComment(e)}
                        className="flex gap-2"
                      >
                        <Input
                          value={commentBody}
                          onChange={(e) => setCommentBody(e.target.value)}
                          placeholder="Comment on selected block…"
                          className="h-8 text-xs"
                        />
                        <Button type="submit" size="sm" disabled={!commentBody.trim() || commentLocked}>
                          Post
                        </Button>
                      </form>

                      <div className="max-h-[380px] space-y-2 overflow-y-auto pr-1">
                        {visibleComments.length === 0 ? (
                          <p className="py-6 text-center text-xs text-muted-foreground">
                            No comments yet. Select any block and add feedback.
                          </p>
                        ) : (
                          visibleComments.map((c) => (
                            <div
                              key={c.id}
                              className="rounded-xl border border-border/60 bg-background/40 p-3 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium text-foreground">
                                  {c.authorName}
                                </span>
                                {!c.resolvedAt ? (
                                  <button
                                    type="button"
                                    onClick={() => void handleResolveComment(c.id)}
                                    disabled={commentLocked}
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
                          ))
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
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

                      <div className="max-h-[380px] space-y-2 overflow-y-auto pr-1">
                        {detail.versions.length === 0 ? (
                          <p className="py-6 text-center text-xs text-muted-foreground">
                            No snapshots yet. Auto-snapshots run every 5 minutes.
                          </p>
                        ) : (
                          detail.versions.map((v) => (
                            <div
                              key={v.id}
                              className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/40 px-3 py-2.5 text-xs"
                            >
                              <div>
                                <p className="font-medium text-foreground">
                                  v{v.versionNumber} · {v.label}
                                </p>
                                <p className="text-[11px] text-muted-foreground">
                                  {v.reason} · {new Date(v.createdAt).toLocaleString()}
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
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </aside>
            ) : null}
          </div>
        </div>
      )}
    </AppStudioFrame>
  );
}
