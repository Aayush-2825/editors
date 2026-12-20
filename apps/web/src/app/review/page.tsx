"use client";

import * as React from "react";
import Link from "next/link";
import { ClapperboardIcon, FilmIcon, PlayIcon } from "lucide-react";
import { Badge, Skeleton, toast } from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import {
  api,
  type WorkspaceCurrentResponse,
  type WorkspaceProjectRow,
} from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { fetchAll, PICKER_CAP } from "@/lib/use-cursor-list";

const QUEUE_PROJECTS = 12;

interface ReviewQueueItem {
  versionId: string;
  assetId: string;
  projectId: string;
  projectName: string;
  title: string;
  versionNumber: number;
  status: string;
  durationSeconds: number | null;
  createdAt: string;
}

export default function ReviewQueuePage() {
  const [current, setCurrent] = React.useState<WorkspaceCurrentResponse | null>(null);
  const [items, setItems] = React.useState<ReviewQueueItem[]>([]);
  const [statusFilter, setStatusFilter] = React.useState<string>("all");
  const [loading, setLoading] = React.useState(true);
  /** What the queue leaves out, so that it never looks complete when it is not. */
  const [cut, setCut] = React.useState({ projects: false, assets: false });

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [ws, projRes] = await Promise.all([
          api.getCurrentWorkspace(),
          api.listProjects(undefined, { limit: QUEUE_PROJECTS }),
        ]);
        if (!active) return;
        setCurrent(ws);

        const videoResponses = await Promise.all(
          projRes.projects.map((p: WorkspaceProjectRow) =>
            fetchAll(
              (page) => api.listProjectVideos(p.id, undefined, { ...page, archived: "false" }),
              (page) => page.assets,
            )
              .then((res) => ({ project: p, assets: res.items, truncated: res.truncated }))
              .catch(() => ({ project: p, assets: [], truncated: false })),
          ),
        );
        if (!active) return;
        setCut({
          projects: Boolean(projRes.nextCursor),
          assets: videoResponses.some((entry) => entry.truncated),
        });

        const queue: ReviewQueueItem[] = [];
        for (const entry of videoResponses) {
          for (const asset of entry.assets) {
            if (asset.isArchived) continue;
            const ver = [...(asset.versions ?? [])].sort(
              (a, b) => b.versionNumber - a.versionNumber,
            )[0];
            if (!ver) continue;
            queue.push({
              versionId: ver.id,
              assetId: asset.id,
              projectId: entry.project.id,
              projectName: entry.project.name,
              title: asset.title,
              versionNumber: ver.versionNumber,
              // Versions queued before the rename are processing.
              status: ver.transcodeStatus === "queued" ? "processing" : ver.transcodeStatus,
              durationSeconds: ver.durationMs ? Math.round(ver.durationMs / 1000) : null,
              createdAt: ver.createdAt,
            });
          }
        }
        setItems(queue);
      } catch (err) {
        if (active) {
          toast.error(errorCopy(err, "Could not load review queue."));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const readyCount = items.filter((i) => i.status === "ready").length;
  const processingCount = items.filter((i) => i.status === "processing").length;
  const failedCount = items.filter((i) => i.status === "failed").length;

  const filtered = items.filter((i) => {
    if (statusFilter === "all") return true;
    return i.status === statusFilter;
  });

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={current?.workspace.name ?? "Studio"}
      workspaceStatus={current?.workspace.status}
      breadcrumbs={[{ label: "Review" }]}
      pageTitle="Review Queue"
    >
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left status sidebar inspired by ref-6 */}
        <aside className="space-y-3 rounded-2xl border border-border bg-surface p-card lg:col-span-3">
          <p className="px-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Statuses
          </p>
          <div className="space-y-1">
            {[
              { id: "all", label: "All Cuts", count: items.length, dot: "bg-zinc-400" },
              { id: "ready", label: "Ready for Review", count: readyCount, dot: "bg-emerald-400" },
              { id: "processing", label: "Transcoding", count: processingCount, dot: "bg-amber-400" },
              { id: "failed", label: "Failed", count: failedCount, dot: "bg-rose-500" },
            ].map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStatusFilter(s.id)}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
                  statusFilter === s.id
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground"
                }`}
              >
                <span className="flex items-center gap-2">
                  <span className={`size-2 rounded-full ${s.dot}`} />
                  <span>{s.label}</span>
                </span>
                <span className="font-mono text-xs">{s.count}</span>
              </button>
            ))}
          </div>
        </aside>

        {/* Right asset grid */}
        <section className="space-y-4 lg:col-span-9">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ClapperboardIcon className="size-4 text-fg-muted" />
              <h2 className="text-sm font-medium text-foreground">
                {filtered.length} {filtered.length === 1 ? "Asset" : "Assets"}
              </h2>
            </div>
          </div>

          {cut.projects ? (
            <p className="text-xs text-muted-foreground">
              Cuts from the {QUEUE_PROJECTS} most recently updated projects.
            </p>
          ) : null}
          {cut.assets ? (
            <p className="text-xs text-muted-foreground">
              Only the first {PICKER_CAP} videos of a project are included.
            </p>
          ) : null}

          {loading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Skeleton className="h-52 rounded-2xl" />
              <Skeleton className="h-52 rounded-2xl" />
              <Skeleton className="h-52 rounded-2xl" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="rounded-2xl border border-border bg-surface p-10 text-center">
              <FilmIcon className="mx-auto mb-3 size-8 text-muted-foreground" />
              <p className="text-sm font-medium text-foreground">No video cuts in this queue</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Upload a video cut inside any project to start frame-accurate review.
              </p>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((item) => (
                <Link
                  key={item.versionId}
                  href={`/projects/${encodeURIComponent(item.projectId)}/videos/${encodeURIComponent(item.versionId)}`}
                  className="group flex flex-col justify-between gap-3 rounded-2xl border border-border bg-surface p-card transition-colors hover:border-zinc-700 hover:bg-raised"
                >
                  <div className="relative flex aspect-video items-center justify-center rounded-xl bg-canvas">
                    <PlayIcon className="size-8 text-muted-foreground transition-transform group-hover:scale-110 group-hover:text-fg-strong" />
                    <span className="absolute top-2 right-2 rounded-full bg-black/70 px-2 py-0.5 font-mono text-xs text-emerald-400">
                      v{item.versionNumber}
                    </span>
                    {item.durationSeconds ? (
                      <span className="absolute right-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 font-mono text-xs text-foreground">
                        {Math.floor(item.durationSeconds / 60)}:
                        {String(Math.floor(item.durationSeconds % 60)).padStart(2, "0")}
                      </span>
                    ) : null}
                  </div>

                  <div className="space-y-1.5">
                    <p className="truncate text-sm font-medium text-foreground">
                      {item.title}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {item.projectName}
                    </p>
                  </div>

                  <div className="flex items-center justify-between border-t border-border/60 pt-2.5 text-xs">
                    <Badge variant={item.status === "ready" ? "success" : "secondary"}>
                      {item.status}
                    </Badge>
                    <span className="font-mono text-muted-foreground">
                      {new Date(item.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>
    </AppStudioFrame>
  );
}
