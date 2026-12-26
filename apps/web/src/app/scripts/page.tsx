"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowUpRightIcon,
  CheckCircle2Icon,
  FileTextIcon,
  FolderKanbanIcon,
  GlobeIcon,
  LockIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react";
import { type ScriptVisibility } from "@repo/shared";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Skeleton,
  toast,
} from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { api, type WorkspaceCurrentResponse, type WorkspaceProjectRow, type Perm } from "@/lib/api-client";
import { locked, offers } from "@/lib/perm";
import { errorCopy } from "@/lib/reason-copy";
import { fetchAllProjects, PROJECTS_CUT } from "@/lib/use-cursor-list";

type ScriptRow = Awaited<ReturnType<typeof api.listScripts>>["scripts"][number];
type FilterTab = "all" | "workspace" | "project" | "restricted" | "approved";

export default function ScriptsPage() {
  const [current, setCurrent] = React.useState<WorkspaceCurrentResponse | null>(null);
  const [scripts, setScripts] = React.useState<ScriptRow[]>([]);
  const [projects, setProjects] = React.useState<WorkspaceProjectRow[]>([]);
  const [projectsCut, setProjectsCut] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [perm, setPerm] = React.useState<Perm>();
  const [filter, setFilter] = React.useState<FilterTab>("all");
  const [search, setSearch] = React.useState("");

  const [createOpen, setCreateOpen] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const [visibility, setVisibility] = React.useState<ScriptVisibility>("workspace");
  const [projectId, setProjectId] = React.useState("");
  const [creating, setCreating] = React.useState(false);

  const loadAll = React.useCallback(async () => {
    const [ws, scrRes, projRes] = await Promise.all([
      api.getCurrentWorkspace(),
      api.listScripts(),
      fetchAllProjects().catch(() => ({ items: [], truncated: false })),
    ]);
    setCurrent(ws);
    setScripts(scrRes.scripts);
    setPerm(scrRes._perm);
    setProjects(projRes.items);
    setProjectsCut(projRes.truncated);
  }, []);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [ws, scrRes, projRes] = await Promise.all([
          api.getCurrentWorkspace(),
          api.listScripts(),
          fetchAllProjects().catch(() => ({ items: [], truncated: false })),
        ]);
        if (!active) return;
        setCurrent(ws);
        setScripts(scrRes.scripts);
        setPerm(scrRes._perm);
        setProjects(projRes.items);
        setProjectsCut(projRes.truncated);
      } catch (err) {
        if (active) {
          toast.error(errorCopy(err, "Could not load scripts."));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const canCreate = offers(perm, "write_script");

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
      toast.error(errorCopy(err, "Could not create script."));
    } finally {
      setCreating(false);
    }
  };

  const filteredScripts = scripts.filter((s) => {
    if (filter === "approved" && s.approvalStatus !== "approved") return false;
    if (
      (filter === "workspace" || filter === "project" || filter === "restricted") &&
      s.visibility !== filter
    ) {
      return false;
    }
    if (search.trim()) {
      return s.title.toLowerCase().includes(search.trim().toLowerCase());
    }
    return true;
  });

  const approvedCount = scripts.filter((s) => s.approvalStatus === "approved").length;
  const convertedCount = scripts.filter((s) => Boolean(s.convertedProjectId)).length;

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
          <Button
            variant="brand"
            size="sm"
            disabled={locked(perm, "write_script")}
            onClick={() => setCreateOpen(true)}
          >
            <PlusIcon className="size-4" />
            <span>New script</span>
          </Button>
        ) : null
      }
    >
      <div className="space-y-6">
        {/* Studio Summary & Controls */}
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-border bg-surface p-4">
            <p className="text-xs text-muted-foreground">Total scripts</p>
            <p className="mt-1 font-mono text-2xl font-semibold text-foreground">
              {scripts.length}
            </p>
          </div>
          <div className="rounded-2xl border border-border bg-surface p-4">
            <p className="text-xs text-muted-foreground">Approved scripts</p>
            <p className="mt-1 font-mono text-2xl font-semibold text-emerald-400">
              {approvedCount}
            </p>
          </div>
          <div className="rounded-2xl border border-border bg-surface p-4">
            <p className="text-xs text-muted-foreground">Converted to projects</p>
            <p className="mt-1 font-mono text-2xl font-semibold text-fg-strong">
              {convertedCount}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "all", label: "All" },
                { id: "workspace", label: "Workspace" },
                { id: "project", label: "Project" },
                { id: "restricted", label: "Restricted" },
                { id: "approved", label: "Approved" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={filter === tab.id}
                onClick={() => setFilter(tab.id)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  filter === tab.id
                    ? "border-control bg-selected text-fg-strong"
                    : "border-border bg-surface text-muted-foreground hover:text-foreground"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Filter scripts"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter scripts..."
              className="h-9 pl-8 text-xs"
            />
          </div>
        </div>

        {loading ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Skeleton className="h-36 rounded-2xl" />
            <Skeleton className="h-36 rounded-2xl" />
            <Skeleton className="h-36 rounded-2xl" />
          </div>
        ) : filteredScripts.length === 0 ? (
          <div className="rounded-2xl border border-border bg-surface p-10 text-center">
            <FileTextIcon className="mx-auto mb-3 size-9 text-muted-foreground" />
            <p className="text-sm font-medium text-foreground">
              {scripts.length === 0 ? "No scripts yet" : "No matching scripts"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {canCreate
                ? "Start a collaborative BlockNote script with production sections, video embeds, and real-time Yjs sync."
                : "Scripts shared with you or your assigned projects will appear here."}
            </p>
            {canCreate ? (
              <Button
                variant="brand"
                size="sm"
                className="mt-4"
                onClick={() => setCreateOpen(true)}
              >
                <PlusIcon className="size-4" />
                <span>Create first script</span>
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredScripts.map((s) => (
              <Link
                key={s.id}
                href={`/scripts/${encodeURIComponent(s.id)}`}
                className="group flex flex-col justify-between gap-4 rounded-2xl border border-border bg-surface p-card transition-colors hover:border-zinc-700 hover:bg-raised"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="line-clamp-2 text-base font-medium text-foreground group-hover:text-white">
                      {s.title}
                    </h2>
                    <ArrowUpRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-fg-strong" />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant={s.approvalStatus === "approved" ? "success" : "secondary"}
                    >
                      {s.approvalStatus === "approved" ? (
                        <CheckCircle2Icon className="mr-1 size-3" />
                      ) : null}
                      {s.approvalStatus}
                    </Badge>

                    <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                      {s.visibility === "restricted" ? (
                        <LockIcon className="size-3" />
                      ) : s.visibility === "project" ? (
                        <FolderKanbanIcon className="size-3" />
                      ) : (
                        <GlobeIcon className="size-3" />
                      )}
                      <span className="capitalize">{s.visibility}</span>
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-border/60 pt-3 text-xs text-muted-foreground">
                  <span className="font-mono">
                    Updated {new Date(s.updatedAt).toLocaleDateString()}
                  </span>
                  {s.convertedProjectId ? (
                    <span className="font-medium text-emerald-400">
                      Project linked
                    </span>
                  ) : null}
                </div>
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
              <label htmlFor="script-title" className="text-xs font-medium text-muted-foreground">
                Title
              </label>
              <Input
                id="script-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Q4 Product Launch — Script v1"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="script-visibility" className="text-xs font-medium text-muted-foreground">
                Visibility tier
              </label>
              <select
                id="script-visibility"
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as ScriptVisibility)}
                className="w-full rounded-lg border border-control bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="workspace">Workspace (all internal members)</option>
                <option value="project">Project (assigned project members)</option>
                <option value="restricted">Restricted (creator + owners/PMs)</option>
              </select>
            </div>
            {visibility === "project" ? (
              <div className="space-y-1.5">
                <label htmlFor="script-project" className="text-xs font-medium text-muted-foreground">
                  Linked project
                </label>
                <select
                  id="script-project"
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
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
