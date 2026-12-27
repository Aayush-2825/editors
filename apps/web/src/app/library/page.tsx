"use client";

import * as React from "react";
import {
  DownloadIcon,
  FolderIcon,
  LayersIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";
import { RESOURCE_CATEGORIES } from "@repo/shared";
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
import { useWorkspaceSession } from "@/components/providers";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { Button as ReasonButton } from "@/components/ui/button";
import { api, type Perm } from "@/lib/api-client";
import { locked, offers } from "@/lib/perm";
import { errorCopy, readOnlyReason } from "@/lib/reason-copy";

type ResourceRow = Awaited<
  ReturnType<typeof api.listLibraryResources>
>["resources"][number];

const CATEGORY_LABELS: Record<string, string> = {
  all: "All Assets",
  editing_kit: "Editing Kit",
  editing_assets: "Editing Assets",
  b_roll: "B-Roll",
  products_brand: "Products & Brand",
  audio_bank: "Audio Bank",
  other: "Other",
};

export default function LibraryPage() {
  const isOwner = useWorkspaceSession()?.currentWorkspace?._perm?.actions.includes("view_billing") ?? false;
  const [resources, setResources] = React.useState<ResourceRow[]>([]);
  const [category, setCategory] = React.useState<string>("all");
  const [search, setSearch] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [perm, setPerm] = React.useState<Perm>();

  const [addOpen, setAddOpen] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const [newCat, setNewCat] = React.useState<string>("editing_kit");
  const [kind, setKind] = React.useState<string>("lut");
  const [fileName, setFileName] = React.useState("");
  const [url, setUrl] = React.useState("");

  const loadResources = React.useCallback(async () => {
    const res = await api.listLibraryResources();
    setResources(res.resources);
    setPerm(res._perm);
  }, []);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await api.listLibraryResources();
        if (active) setResources(res.resources);
        if (active) setPerm(res._perm);
      } catch (err) {
        if (active) {
          toast.error(errorCopy(err, "Could not load library."));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const canManage = offers(perm, "manage_library");

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !url.trim()) return;
    try {
      await api.createLibraryResource({
        title: title.trim(),
        category: newCat,
        kind,
        fileName: fileName.trim() || title.trim(),
        url: url.trim(),
      });
      setTitle("");
      setFileName("");
      setUrl("");
      setAddOpen(false);
      await loadResources();
      toast.success("Resource added to library.");
    } catch (err) {
      toast.error(errorCopy(err, "Failed to add resource."));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteLibraryResource(id);
      await loadResources();
    } catch (err) {
      toast.error(errorCopy(err, "Delete failed."));
    }
  };

  const editingKit = resources.filter((r) => r.category === "editing_kit");
  const filtered = resources.filter((r) => {
    if (category !== "all" && r.category !== category) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        r.title.toLowerCase().includes(q) ||
        r.fileName.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName="Studio"
      breadcrumbs={[{ label: "Library" }]}
      pageTitle="Resource Library"
      headerActions={
        canManage ? (
          <ReasonButton
            flat
            variant="primary"
            size="sm"
            disabledReason={locked(perm, "manage_library") ? readOnlyReason(isOwner) : undefined}
            onClick={() => setAddOpen(true)}
          >
            <PlusIcon className="size-4" />
            <span>Add resource</span>
          </ReasonButton>
        ) : null
      }
    >
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left folder tree inspired by ref-7 */}
        <aside aria-label="Collections" className="space-y-2 rounded-2xl border border-border bg-surface p-4 lg:col-span-3">
          <p className="px-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Collections
          </p>
          {["all", ...RESOURCE_CATEGORIES].map((cat) => {
            const count =
              cat === "all"
                ? resources.length
                : resources.filter((r) => r.category === cat).length;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
                  category === cat
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground"
                }`}
              >
                <span className="flex items-center gap-2">
                  <FolderIcon className="size-3.5 text-fg-muted" />
                  <span>{CATEGORY_LABELS[cat] ?? cat}</span>
                </span>
                <span className="font-mono text-xs">{count}</span>
              </button>
            );
          })}
        </aside>

        {/* Right Editing Kit + Asset Grid */}
        <section className="space-y-6 lg:col-span-9">
          {editingKit.length > 0 ? (
            <div className="space-y-3 rounded-2xl border border-border bg-surface p-card">
              <div className="flex items-center gap-2">
                <LayersIcon className="size-4 text-fg-muted" />
                <h2 className="text-sm font-medium text-foreground">Editing Kit</h2>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {editingKit.slice(0, 4).map((item) => (
                  <a
                    key={item.id}
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center justify-between gap-2 rounded-xl border border-border bg-background/50 p-3 text-xs transition-colors hover:bg-secondary/50"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">{item.title}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {item.fileName}
                      </p>
                    </div>
                    <DownloadIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  </a>
                ))}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full sm:w-72">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="Find in the library"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Find in the library..."
                className="h-9 pl-8 text-xs"
              />
            </div>
            <Badge variant="secondary">{filtered.length} files</Badge>
          </div>

          {loading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Skeleton className="h-32 rounded-2xl" />
              <Skeleton className="h-32 rounded-2xl" />
              <Skeleton className="h-32 rounded-2xl" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="rounded-2xl border border-border bg-surface p-10 text-center">
              <p className="text-sm font-medium text-foreground">No resources yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Add brand logos, LUTs, caption presets, fonts, or audio packs for your team.
              </p>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((res) => (
                <div
                  key={res.id}
                  className="flex flex-col justify-between gap-3 rounded-2xl border border-border bg-surface p-4"
                >
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <p className="truncate text-sm font-medium text-foreground">
                        {res.title}
                      </p>
                      <Badge variant="secondary">{res.kind}</Badge>
                    </div>
                    <p className="truncate font-mono text-xs text-muted-foreground">
                      {res.fileName}
                    </p>
                  </div>
                  <div className="flex items-center justify-between border-t border-border/60 pt-2.5">
                    <a
                      href={res.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-fg-strong hover:underline"
                    >
                      <DownloadIcon className="size-3.5" />
                      <span>Open / Download</span>
                    </a>
                    {canManage ? (
                      <ReasonButton
                        flat
                        size="sm"
                        variant="ghost"
                        aria-label={`Delete ${res.title}`}
                        disabledReason={locked(perm, "manage_library") ? readOnlyReason(isOwner) : undefined}
                        onClick={() => void handleDelete(res.id)}
                      >
                        <Trash2Icon className="size-3.5" />
                      </ReasonButton>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add library resource</DialogTitle>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="resource-title" className="text-xs font-medium text-muted-foreground">
                Title
              </label>
              <Input
                id="resource-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Sony S-Log3 Rec.709 LUT"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <select
                aria-label="Collection"
                value={newCat}
                onChange={(e) => setNewCat(e.target.value)}
                className="rounded-lg border border-control bg-background px-3 py-2 text-xs text-foreground"
              >
                {RESOURCE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABELS[c] ?? c}
                  </option>
                ))}
              </select>
              <select
                aria-label="Kind"
                value={kind}
                onChange={(e) => setKind(e.target.value)}
                className="rounded-lg border border-control bg-background px-3 py-2 text-xs text-foreground"
              >
                <option value="lut">Color LUT</option>
                <option value="caption_preset">Caption Preset</option>
                <option value="font">Font</option>
                <option value="logo">Brand Logo</option>
                <option value="audio">Audio</option>
                <option value="video">Video</option>
                <option value="file">File</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="resource-file" className="text-xs font-medium text-muted-foreground">
                File name (optional)
              </label>
              <Input
                id="resource-file"
                value={fileName}
                onChange={(e) => setFileName(e.target.value)}
                placeholder="e.g. Studio_Rec709.cube"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="resource-url" className="text-xs font-medium text-muted-foreground">
                Address of the file
              </label>
              <Input
                id="resource-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setAddOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!title.trim() || !url.trim()}>
                Save
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </AppStudioFrame>
  );
}
