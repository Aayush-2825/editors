"use client";

import * as React from "react";
import {
  CopyIcon,
  FolderIcon,
  Link2Icon,
  PlusIcon,
  Trash2Icon,
  VideoIcon,
} from "lucide-react";
import type { ShareLinkMode, ShareLinkScope } from "@repo/shared";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  FilmLeader,
  Input,
  Label,
  RenderBar,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from "@repo/ui";
import {
  api,
  type ProjectFolderRow,
  type ShareLinkRow,
  type VideoAssetRow,
} from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { fetchAll, PICKER_CAP, useCursorList } from "@/lib/use-cursor-list";
import { LoadMore } from "@/components/ui/data-table";

/** Every video of the project for the picker, up to its cap. */
const allVideos = (projectId: string) =>
  fetchAll((page) => api.listProjectVideos(projectId, undefined, page), (page) => page.assets);

const linksOf = (page: { shareLinks: ShareLinkRow[] }) => page.shareLinks;

export interface ProjectSharesPanelProps {
  projectId: string;
}

export function ProjectSharesPanel({ projectId }: ProjectSharesPanelProps) {
  const list = useCursorList({
    queryKey: ["share-links", projectId],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listShareLinks(projectId, undefined, { cursor }, signal),
    itemsOf: linksOf,
  });
  const { items: links, reload: reloadLinks, error: linksError } = list;
  const canCreate = Boolean(list.first?._perm?.actions.includes("share_link_create"));
  React.useEffect(() => {
    if (linksError) toast.error(errorCopy(linksError, "Could not load share links."));
  }, [linksError]);
  const [assets, setAssets] = React.useState<VideoAssetRow[]>([]);
  const [assetsCut, setAssetsCut] = React.useState(false);
  const [folders, setFolders] = React.useState<ProjectFolderRow[]>([]);
  const [loading, setLoading] = React.useState(true);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [scope, setScope] = React.useState<ShareLinkScope>("video");
  const [mode, setMode] = React.useState<ShareLinkMode>("review");
  const [selectedAssetId, setSelectedAssetId] = React.useState<string>("");
  const [selectedFolder, setSelectedFolder] = React.useState<string>("all");
  const [canComment, setCanComment] = React.useState(true);
  // Off unless asked for: a guest cannot decide before B6, so the box would promise too much.
  const [canApprove, setCanApprove] = React.useState(false);
  const [canDownload, setCanDownload] = React.useState(false);
  const [passcode, setPasscode] = React.useState("");
  const [expiresDate, setExpiresDate] = React.useState("");
  const [generatedUrl, setGeneratedUrl] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);

  const loadData = React.useCallback(async () => {
    try {
      const [videosRes, foldersRes] = await Promise.all([
        allVideos(projectId),
        api.listProjectFolders(projectId),
      ]);
      setAssets(videosRes.items);
      setAssetsCut(videosRes.truncated);
      setFolders(foldersRes.folders);
      if (videosRes.items[0]?.id) {
        setSelectedAssetId((prev) => prev || videosRes.items[0]!.id);
      }
      await reloadLinks();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not load share links."),
      );
    } finally {
      setLoading(false);
    }
  }, [projectId, reloadLinks]);

  React.useEffect(() => {
    let active = true;
    Promise.all([
      allVideos(projectId),
      api.listProjectFolders(projectId),
    ])
      .then(([videosRes, foldersRes]) => {
        if (!active) return;
        setAssets(videosRes.items);
        setAssetsCut(videosRes.truncated);
        setFolders(foldersRes.folders);
        if (videosRes.items[0]?.id) {
          setSelectedAssetId(videosRes.items[0].id);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating || !canCreate) return;
    setCreating(true);
    try {
      const res = await api.createShareLink({
        scope,
        mode,
        projectId,
        ...(scope === "video" && selectedAssetId
          ? { assetId: selectedAssetId }
          : {}),
        ...(scope === "folder" && selectedFolder !== "all"
          ? { folderName: selectedFolder }
          : {}),
        canComment: mode === "review" ? canComment : false,
        canApprove: mode === "review" ? canApprove : false,
        canDownload,
        ...(passcode.trim() ? { passcode: passcode.trim() } : {}),
        ...(expiresDate
          ? { expiresAt: new Date(`${expiresDate}T23:59:59Z`).toISOString() }
          : {}),
      });
      setGeneratedUrl(`${window.location.origin}/share/${res.token}`);
      toast.success("Share link created.");
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not create share link."),
      );
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string, expectedRowVersion: number) => {
    try {
      await api.revokeShareLink(id, expectedRowVersion);
      toast.success("Share link revoked.");
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not revoke share link."),
      );
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          Share individual cuts or entire folders for external Review or Presentation.
        </p>
        {canCreate ? (
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setGeneratedUrl(null);
              setCreateOpen(true);
            }}
          >
            <PlusIcon className="size-3.5" />
            New share link
          </Button>
        ) : null}
      </div>

      {loading || list.loading ? (
        <RenderBar label="Loading share links" />
      ) : links.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia>
              <FilmLeader />
            </EmptyMedia>
            <EmptyTitle>No share links yet</EmptyTitle>
            <EmptyDescription>
              Create a Review or Presentation link for a single video or an entire folder.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="divide-y divide-border rounded-md border border-border bg-card">
          {links.map((link) => {
            const asset = link.assetId
              ? assets.find((a) => a.id === link.assetId)
              : null;
            const isRevoked = Boolean(link.revokedAt);
            return (
              <div
                key={link.id}
                className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-center gap-3">
                  {link.scope === "folder" ? (
                    <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <VideoIcon className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <div className="min-w-0">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {link.scope === "folder"
                        ? `Folder: ${link.folderName ?? "All client-visible cuts"}`
                        : (asset?.title ?? "Video cut")}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {link.mode === "presentation" ? "Presentation" : "Review"}
                      {link.canComment ? " · Comments" : ""}
                      {link.canApprove ? " · Approvals" : ""}
                      {link.canDownload ? " · Download" : ""}
                      {link.hasPasscode ? " · Passcode" : ""}
                      {isRevoked ? " · Revoked" : ""}
                    </span>
                  </div>
                </div>

                {link._perm.actions.includes("share_link_revoke") && !isRevoked ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground hover:text-destructive"
                    onClick={() => {
                      void handleRevoke(link.id, link.rowVersion);
                    }}
                  >
                    <Trash2Icon className="size-3.5" />
                    Revoke
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {list.hasMore ? <LoadMore loading={list.loadingMore} onClick={list.loadMore} /> : null}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create share link</DialogTitle>
            <DialogDescription>
              Configure scope, Review vs. Presentation mode, permissions, and security.
            </DialogDescription>
          </DialogHeader>

          {generatedUrl ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="share-link-output">Shareable URL</Label>
                <div className="flex gap-2">
                  <Input
                    id="share-link-output"
                    readOnly
                    value={generatedUrl}
                    className="min-h-11 font-mono text-xs"
                  />
                  <Button
                    type="button"
                    className="min-h-11 shrink-0"
                    onClick={() => {
                      void navigator.clipboard.writeText(generatedUrl);
                      toast.success("Copied share link.");
                    }}
                  >
                    <CopyIcon className="size-4" />
                    Copy
                  </Button>
                </div>
              </div>
              <DialogFooter>
                <Button type="button" onClick={() => setCreateOpen(false)}>
                  Done
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <form onSubmit={handleCreate} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Scope</Label>
                  <Select
                    value={scope}
                    onValueChange={(v) => setScope(v as ShareLinkScope)}
                  >
                    <SelectTrigger className="min-h-11">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="video">Single video</SelectItem>
                      <SelectItem value="folder">Project folder</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label>Mode</Label>
                  <Select
                    value={mode}
                    onValueChange={(v) => setMode(v as ShareLinkMode)}
                  >
                    <SelectTrigger className="min-h-11">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="review">Review</SelectItem>
                      <SelectItem value="presentation">Presentation</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {scope === "video" ? (
                <div className="space-y-1.5">
                  <Label>Video cut</Label>
                  <Select
                    value={selectedAssetId}
                    onValueChange={setSelectedAssetId}
                  >
                    <SelectTrigger className="min-h-11">
                      <SelectValue placeholder="Select video" />
                    </SelectTrigger>
                    <SelectContent>
                      {assets.map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {assetsCut ? (
                    <p className="text-xs text-muted-foreground">Only the first {PICKER_CAP} videos are listed.</p>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label>Folder</Label>
                  <Select
                    value={selectedFolder}
                    onValueChange={setSelectedFolder}
                  >
                    <SelectTrigger className="min-h-11">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">
                        All client-visible cuts
                      </SelectItem>
                      {folders.map((f) => (
                        <SelectItem key={f.id} value={f.name}>
                          {f.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="space-y-2 rounded-md border border-border bg-background p-3 text-xs">
                {mode === "review" ? (
                  <>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={canComment}
                        onChange={(e) => setCanComment(e.target.checked)}
                      />
                      Allow timestamped comments &amp; annotations
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={canApprove}
                        onChange={(e) => setCanApprove(e.target.checked)}
                      />
                      Allow Approve / Request changes decisions
                    </label>
                  </>
                ) : null}
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={canDownload}
                    onChange={(e) => setCanDownload(e.target.checked)}
                  />
                  Allow original file download
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="share-pass">Passcode (optional)</Label>
                  <Input
                    id="share-pass"
                    type="password"
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder="4+ chars"
                    className="min-h-11"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="share-exp">Expires (optional)</Label>
                  <Input
                    id="share-exp"
                    type="date"
                    value={expiresDate}
                    onChange={(e) => setExpiresDate(e.target.value)}
                    className="min-h-11 font-mono"
                  />
                </div>
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setCreateOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={creating}>
                  <Link2Icon className="size-3.5" />
                  {creating ? "Creating..." : "Create link"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
