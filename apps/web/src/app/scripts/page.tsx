"use client";

import * as React from "react";
import Link from "next/link";
import { FileTextIcon, LockIcon, PlusIcon, UsersIcon } from "lucide-react";
import { canCreateScript, type ScriptVisibility } from "@repo/shared";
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
  type WorkspaceProjectRow,
} from "@/lib/api-client";

type ScriptRow = Awaited<ReturnType<typeof api.listScripts>>["scripts"][number];

export default function ScriptsPage() {
  const [current, setCurrent] = React.useState<WorkspaceCurrentResponse | null>(null);
  const [scripts, setScripts] = React.useState<ScriptRow[]>([]);
  const [projects, setProjects] = React.useState<WorkspaceProjectRow[]>([]);
  const [loading, setLoading] = React.useState(true);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const [visibility, setVisibility] = React.useState<ScriptVisibility>("workspace");
  const [projectId, setProjectId] = React.useState("");
  const [creating, setCreating] = React.useState(false);

  const loadAll = React.useCallback(async () => {
    const [ws, scrRes, projRes] = await Promise.all([
      api.getCurrentWorkspace(),
      api.listScripts(),
      api.listProjects().catch(() => ({ projects: [] })),
    ]);
    setCurrent(ws);
    setScripts(scrRes.scripts);
    setProjects(projRes.projects);
  }, []);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [ws, scrRes, projRes] = await Promise.all([
          api.getCurrentWorkspace(),
          api.listScripts(),
          api.listProjects().catch(() => ({ projects: [] })),
        ]);
        if (!active) return;
        setCurrent(ws);
        setScripts(scrRes.scripts);
        setProjects(projRes.projects);
      } catch (err) {
        if (active) {
          toast.error(err instanceof ApiClientError ? err.message : "Could not load scripts.");
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const canCreate = canCreateScript(
    current?.actor.role,
    Boolean(current?.actor.isPlatformAdmin),
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setCreating(true);
    try {
      await api.createScript({
        title: title.trim(),
        visibility,
        projectId: visibility === "project" && projectId ? projectId : null,
      });
      setTitle("");
      setProjectId("");
      setCreateOpen(false);
      await loadAll();
      toast.success("Script created.");
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Could not create script.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={current?.workspace.name ?? "Studio"}
      workspaceStatus={current?.workspace.status}
      breadcrumbs={[{ label: "Scripts" }]}
      pageTitle="Scripts"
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
        canCreate ? (
          <Button variant="brand" size="sm" onClick={() => setCreateOpen(true)}>
            <PlusIcon className="size-4" />
            <span>New script</span>
          </Button>
        ) : null
      }
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            Collaborative scripts, outlines, and ideas with 3-tier visibility.
          </p>
          <Badge variant="secondary">{scripts.length} scripts</Badge>
        </div>

        {loading ? (
          <p className="text-sm text-muted-foreground">Loading scripts…</p>
        ) : scripts.length === 0 ? (
          <div className="rounded-2xl border border-border bg-[#141417] p-8 text-center">
            <FileTextIcon className="mx-auto mb-3 size-8 text-muted-foreground" />
            <p className="text-sm font-medium text-foreground">No scripts yet</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {canCreate
                ? "Create your first collaborative script or video idea."
                : "Scripts shared with you or your projects will appear here."}
            </p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {scripts.map((s) => (
              <Link
                key={s.id}
                href={`/scripts/${encodeURIComponent(s.id)}`}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-border bg-[#141417] p-5 transition-colors hover:bg-secondary/40"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="truncate text-base font-medium text-foreground">
                      {s.title}
                    </h2>
                    <Badge
                      variant={
                        s.approvalStatus === "approved" ? "success" : "secondary"
                      }
                    >
                      {s.approvalStatus}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    {s.visibility === "restricted" ? (
                      <LockIcon className="size-3.5" />
                    ) : (
                      <UsersIcon className="size-3.5" />
                    )}
                    <span className="capitalize">{s.visibility}</span>
                    {s.convertedProjectId ? (
                      <span className="text-emerald-400">· Converted to project</span>
                    ) : null}
                  </div>
                </div>
                <p className="font-mono text-[11px] text-muted-foreground">
                  Updated {new Date(s.updatedAt).toLocaleDateString()}
                </p>
              </Link>
            ))}
          </div>
        )}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New collaborative script</DialogTitle>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                Title
              </label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Q4 Product Launch — Script v1"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                Visibility tier
              </label>
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as ScriptVisibility)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="workspace">Workspace (all internal members)</option>
                <option value="project">Project (assigned project members)</option>
                <option value="restricted">Restricted (creator + owners/PMs)</option>
              </select>
            </div>
            {visibility === "project" ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  Linked project
                </label>
                <select
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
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
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!title.trim() || creating}>
                Create
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </AppStudioFrame>
  );
}
