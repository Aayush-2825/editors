"use client";

import * as React from "react";
import Link from "next/link";
import {
  CopyIcon,
  ArchiveIcon,
  DownloadIcon,
  FileIcon,
  FilmIcon,
  FolderIcon,
  FolderPlusIcon,
  LayersIcon,
  Share2Icon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import {
  BYTES_PER_GB,
  type ShareLinkMode,
} from "@repo/shared";
import {
  Button,
  CountNumeral,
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
  type VideoAssetRow,
  type VideoListParams,
} from "@/lib/api-client";
import { DuplicateDialog } from "@/components/video/duplicate-dialog";
import type { PendingDuplicate } from "@/lib/upload-queue";
import { ActionButton } from "@/components/ui/action-button";
import { LoadMore } from "@/components/ui/data-table";
import { StatusBadge } from "@/components/ui/status-badge";
import { VersionStack } from "@/components/ui/version-stack";
import { errorCopy } from "@/lib/reason-copy";
import { useCursorList } from "@/lib/use-cursor-list";
import { REVIEW_STATUS } from "@/lib/review-status";
import { uploadFile, type DuplicateChoice } from "@/lib/video-upload";

const assetsOf = (page: { assets: VideoAssetRow[] }) => page.assets;

export interface ProjectVideosPanelProps {
  projectId: string;
}

function formatSize(bytes: number): string {
  if (bytes >= BYTES_PER_GB) {
    return `${(bytes / BYTES_PER_GB).toFixed(2)} GB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ProjectVideosPanel({ projectId }: ProjectVideosPanelProps) {
  const [folders, setFolders] = React.useState<ProjectFolderRow[]>([]);
  const [activeFolder, setActiveFolder] = React.useState<string>("all");
  const [newFolderName, setNewFolderName] = React.useState("");
  const [creatingFolder, setCreatingFolder] = React.useState(false);

  const [uploading, setUploading] = React.useState(false);
  const [uploadProgress, setUploadProgress] = React.useState(0);
  const [uploadQueueStatus, setUploadQueueStatus] = React.useState<{
    index: number;
    total: number;
    fileName: string;
  } | null>(null);
  const [downloadingFolder, setDownloadingFolder] = React.useState(false);
  const [shareFolderOpen, setShareFolderOpen] = React.useState(false);
  const [shareMode, setShareMode] = React.useState<ShareLinkMode>("review");
  const [shareCanComment, setShareCanComment] = React.useState(true);
  const [shareCanApprove, setShareCanApprove] = React.useState(false);
  const [shareCanDownload, setShareCanDownload] = React.useState(true);
  const [sharePasscode, setSharePasscode] = React.useState("");
  const [creatingShare, setCreatingShare] = React.useState(false);
  const [generatedShareUrl, setGeneratedShareUrl] = React.useState<string | null>(
    null,
  );
  const [dragActive, setDragActive] = React.useState(false);
  const [titleInput, setTitleInput] = React.useState("");
  const [targetAssetForVersion, setTargetAssetForVersion] =
    React.useState<VideoAssetRow | null>(null);
  const [confirmDeleteAssetId, setConfirmDeleteAssetId] = React.useState<
    string | null
  >(null);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const [confirmArchiveAssetId, setConfirmArchiveAssetId] = React.useState<string | null>(null);
  const [archivingId, setArchivingId] = React.useState<string | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  /** The "Archived" filter; off, archived videos are left out of every view. */
  const [showArchived, setShowArchived] = React.useState(false);

  /** The server filters and counts; the list here is only what is loaded of it. */
  const filter: VideoListParams = showArchived
    ? { archived: "true" }
    : {
        archived: "false",
        ...(activeFolder === "unfiled"
          ? { unfiled: "true" as const }
          : activeFolder === "all"
            ? {}
            : { folderName: activeFolder }),
      };
  const list = useCursorList({
    queryKey: ["project-videos", projectId, filter],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) =>
      api.listProjectVideos(projectId, undefined, { ...filter, cursor }, signal),
    itemsOf: assetsOf,
  });
  const { items: assets, loading, reload } = list;
  const counts = list.first?.folderCounts;
  /** What the server says may be done in this project (Invariant 11). */
  const projectActions = list.first?._perm?.actions ?? [];

  React.useEffect(() => {
    if (list.error) toast.error(errorCopy(list.error, "Could not load videos."));
  }, [list.error]);

  const canUploadEdit = projectActions.includes("upload");
  const canCreateFolder = projectActions.includes("create_folder");
  const canDeleteFolder = projectActions.includes("delete_folder");
  const canShareFolder = projectActions.includes("share_link_create");

  const loadFolders = React.useCallback(async () => {
    const { folders: rows } = await api.listProjectFolders(projectId);
    setFolders(rows);
  }, [projectId]);

  React.useEffect(() => {
    let active = true;
    api
      .listProjectFolders(projectId)
      .then((res) => active && setFolders(res.folders))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [projectId]);

  const loadData = React.useCallback(async () => {
    try {
      await Promise.all([reload(), loadFolders()]);
    } catch (err) {
      toast.error(errorCopy(err, "Could not load videos."));
    }
  }, [loadFolders, reload]);

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed || creatingFolder) return;
    setCreatingFolder(true);
    try {
      const res = await api.createProjectFolder(projectId, trimmed);
      setNewFolderName("");
      setActiveFolder(res.folder.name);
      toast.success(`Folder "${res.folder.name}" ready.`);
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not create folder."),
      );
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleDeleteFolder = async (folder: ProjectFolderRow) => {
    try {
      await api.deleteProjectFolder(projectId, folder.id);
      if (activeFolder === folder.name) setActiveFolder("all");
      toast.success(`Removed folder "${folder.name}".`);
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not delete folder."),
      );
    }
  };

  const handleMoveAssetFolder = async (
    assetId: string,
    folderName: string | null,
  ) => {
    try {
      await api.updateVideoAsset(assetId, { folderName });
      toast.success(
        folderName ? `Moved to "${folderName}".` : "Moved to Unfiled.",
      );
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not move asset."),
      );
    }
  };

  const handleDownloadVersion = async (versionId: string) => {
    try {
      const res = await api.getVideoDownloadUrl(versionId);
      window.open(res.downloadUrl, "_blank", "noopener,noreferrer");
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not start download."),
      );
    }
  };

  const handleDownloadFolder = async () => {
    if (downloadingFolder) return;
    setDownloadingFolder(true);
    try {
      const options =
        activeFolder === "all"
          ? undefined
          : activeFolder === "unfiled"
            ? { unfiled: true }
            : { folderName: activeFolder };
      const res = await api.getFolderDownloadUrls(projectId, options);
      if (res.files.length === 0) {
        toast.info("No downloadable files in this view.");
        return;
      }
      toast.success(
        `Starting download for ${res.files.length} file${res.files.length === 1 ? "" : "s"}.`,
      );
      res.files.forEach((file, idx) => {
        setTimeout(() => {
          const a = document.createElement("a");
          a.href = file.downloadUrl;
          a.download = file.fileName;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          document.body.appendChild(a);
          a.click();
          a.remove();
        }, idx * 180);
      });
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not download folder."),
      );
    } finally {
      setDownloadingFolder(false);
    }
  };

  const handleCreateFolderShare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      creatingShare ||
      activeFolder === "all" ||
      activeFolder === "unfiled"
    ) {
      return;
    }
    setCreatingShare(true);
    try {
      const res = await api.createShareLink({
        scope: "folder",
        projectId,
        folderName: activeFolder,
        mode: shareMode,
        canComment: shareMode === "review" ? shareCanComment : false,
        canApprove: shareMode === "review" ? shareCanApprove : false,
        canDownload: shareCanDownload,
        passcode: sharePasscode.trim() || undefined,
      });
      const url = `${window.location.origin}/share/${res.token}`;
      setGeneratedShareUrl(url);
      toast.success(`Share link created for "${activeFolder}".`);
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not create folder share link."),
      );
    } finally {
      setCreatingShare(false);
    }
  };

  const handleArchiveAsset = async (asset: VideoAssetRow) => {
    const rowVersion = asset._perm?.rowVersion;
    if (rowVersion === undefined) return;
    setArchivingId(asset.id);
    try {
      await api.archiveVideoAsset(asset.id, rowVersion);
      toast.success(`Archived "${asset.title}".`);
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not archive asset."),
      );
    } finally {
      setConfirmArchiveAssetId(null);
      setArchivingId(null);
      await loadData();
    }
  };

  const handleUnarchiveAsset = async (asset: VideoAssetRow) => {
    const rowVersion = asset._perm?.rowVersion;
    if (rowVersion === undefined) return;
    try {
      await api.unarchiveVideoAsset(asset.id, rowVersion);
      toast.success(`Unarchived "${asset.title}".`);
    } catch (err) {
      toast.error(errorCopy(err));
    }
    await loadData();
  };

  const handleDeleteAsset = async (asset: VideoAssetRow) => {
    setDeletingId(asset.id);
    try {
      await api.deleteVideoAsset(asset.id);
      toast.success(`Deleted "${asset.title}".`);
      setConfirmDeleteAssetId(null);
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not delete asset."),
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleDeleteVersion = async (assetTitle: string, versionId: string, versionNumber: number) => {
    setDeletingId(versionId);
    try {
      await api.deleteVideoVersion(versionId);
      toast.success(`Deleted v${versionNumber} of "${assetTitle}".`);
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not delete version."),
      );
    } finally {
      setDeletingId(null);
    }
  };

  const [uploadKind, setUploadKind] = React.useState<"edit" | "file">("edit");

  /** The question about the file being uploaded; files wait their turn behind it. */
  const [duplicate, setDuplicate] = React.useState<PendingDuplicate | null>(null);

  const handleFilesUpload = async (incomingFiles: File[]) => {
    const versionTarget = targetAssetForVersion;
    if (uploading || incomingFiles.length === 0) return;
    if (!versionTarget && !canUploadEdit) return;
    const filesToUpload = versionTarget ? [incomingFiles[0]!] : incomingFiles;

    setUploading(true);
    setUploadProgress(0);

    let successCount = 0;
    try {
      for (let fileIdx = 0; fileIdx < filesToUpload.length; fileIdx += 1) {
        const file = filesToUpload[fileIdx]!;
        setUploadQueueStatus({
          index: fileIdx + 1,
          total: filesToUpload.length,
          fileName: file.name,
        });
        setUploadProgress(0);

        try {
          const baseTitle = titleInput.trim();
          const computedTitle = versionTarget
            ? versionTarget.title
            : baseTitle
              ? filesToUpload.length > 1
                ? `${baseTitle} (${fileIdx + 1})`
                : baseTitle
              : file.name.replace(/\.[^.]+$/, "");
          const folderName =
            versionTarget?.folderName ??
            (activeFolder === "all" || activeFolder === "unfiled" ? null : activeFolder);

          const result = await uploadFile({
            file,
            onDuplicate: (suggestion) =>
              new Promise<DuplicateChoice>((resolve) =>
                setDuplicate({
                  suggestion,
                  choose: (choice) => {
                    setDuplicate(null);
                    resolve(choice);
                  },
                }),
              ),
            onProgress: setUploadProgress,
            target: versionTarget
              ? { intent: "new_version", projectId, targetDeliverableId: versionTarget.id }
              : uploadKind === "file"
                ? { intent: "project_file", projectId, projectFileKind: "reference" }
                : {
                    intent: "new_deliverable",
                    projectId,
                    newDeliverableName: computedTitle,
                    folderName,
                  },
          });
          if (result) successCount += 1;
        } catch (err) {
          toast.error(`${file.name}: ${errorCopy(err)}`);
        }
      }

      if (successCount > 0) {
        toast.success(
          versionTarget
            ? `Uploaded new version for "${versionTarget.title}".`
            : `Uploaded ${successCount} file${successCount === 1 ? "" : "s"}.`,
        );
        setTitleInput("");
        setTargetAssetForVersion(null);
        await loadData();
      }
    } finally {
      setUploading(false);
      setUploadQueueStatus(null);
    }
  };

  /** Every folder a video can be moved to, empty and archived-only ones included. */
  const folderNames = React.useMemo(() => {
    const names = new Set(folders.map((f) => f.name));
    for (const folder of counts?.folders ?? []) names.add(folder.folderName);
    // A folder holding only archived videos is not counted, but its rows need it.
    for (const asset of assets) {
      if (asset.folderName) names.add(asset.folderName);
    }
    return Array.from(names).sort();
  }, [assets, counts, folders]);

  /** Folders without a filter button, so deleting them is offered apart. Unknown until counted. */
  const emptyFolders = counts
    ? folders.filter((folder) => !counts.folders.some((f) => f.folderName === folder.name))
    : [];

  const archivedCount = counts?.archived ?? 0;

  return (
    <div className="space-y-5">
      {/* Video Folder Maker & Filter Strip */}
      <div className="flex flex-col gap-3 rounded-md border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={!showArchived && activeFolder === "all" ? "secondary" : "ghost"}
            onClick={() => {
              setShowArchived(false);
              setActiveFolder("all");
            }}
            className="gap-1.5"
          >
            All cuts
            <CountNumeral value={counts?.all ?? 0} className="text-xs" />
          </Button>
          {/* Only folders with live videos, which is what a folder button opens. */}
          {(counts?.folders ?? []).map(({ folderName: name, count }) => {
            const folderRow = folders.find((f) => f.name === name);
            return (
              <div key={name} className="inline-flex items-center">
                <Button
                  type="button"
                  size="sm"
                  variant={!showArchived && activeFolder === name ? "secondary" : "ghost"}
                  onClick={() => {
                    setShowArchived(false);
                    setActiveFolder(name);
                  }}
                  className="gap-1.5"
                >
                  <FolderIcon className="size-3.5" />
                  {name}
                  <CountNumeral value={count} className="text-xs" />
                </Button>
                {canDeleteFolder && folderRow ? (
                  <button
                    type="button"
                    onClick={() => {
                      void handleDeleteFolder(folderRow);
                    }}
                    aria-label={`Delete folder ${name}`}
                    className="ml-0.5 inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:text-destructive"
                  >
                    <Trash2Icon className="size-3" />
                  </button>
                ) : null}
              </div>
            );
          })}
          {archivedCount > 0 || showArchived ? (
            <Button
              type="button"
              size="sm"
              variant={showArchived ? "secondary" : "ghost"}
              aria-pressed={showArchived}
              onClick={() => setShowArchived(true)}
              className="gap-1.5"
            >
              <ArchiveIcon className="size-3.5" />
              Archived
              <CountNumeral value={archivedCount} className="text-xs" />
            </Button>
          ) : null}
          {canDeleteFolder && emptyFolders.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>No live videos:</span>
              {emptyFolders.map((folder) => (
                <span key={folder.id} className="inline-flex items-center">
                  {folder.name}
                  <button
                    type="button"
                    onClick={() => {
                      void handleDeleteFolder(folder);
                    }}
                    aria-label={`Delete folder ${folder.name}`}
                    className="ml-0.5 inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:text-destructive"
                  >
                    <Trash2Icon className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!showArchived && assets.some((a) => a.versions[0]?._perm?.actions.includes("download")) ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={downloadingFolder}
              onClick={() => {
                void handleDownloadFolder();
              }}
            >
              <DownloadIcon className="size-3.5" />
              {downloadingFolder
                ? "Preparing..."
                : activeFolder === "all"
                  ? "Download all"
                  : `Download "${activeFolder}"`}
            </Button>
          ) : null}

          {canShareFolder &&
          !showArchived &&
          activeFolder !== "all" &&
          activeFolder !== "unfiled" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setGeneratedShareUrl(null);
                setShareFolderOpen(true);
              }}
            >
              <Share2Icon className="size-3.5" />
              Share folder
            </Button>
          ) : null}

          {canCreateFolder ? (
            <form onSubmit={handleCreateFolder} className="flex items-center gap-2">
              <Input
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="New folder name"
                className="h-9 w-44 text-xs"
              />
              <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={creatingFolder || !newFolderName.trim()}
              >
                <FolderPlusIcon className="size-3.5" />
                Add folder
              </Button>
            </form>
          ) : null}
        </div>
      </div>

      <DuplicateDialog pending={duplicate} />

      <input
        ref={fileInputRef}
        type="file"
        multiple={!targetAssetForVersion}
        accept={targetAssetForVersion || uploadKind === "file" ? undefined : "video/*"}
        className="hidden"
        onChange={(e) => {
          const selected = Array.from(e.target.files ?? []);
          if (selected.length > 0) void handleFilesUpload(selected);
          e.target.value = "";
        }}
      />

      {canUploadEdit ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!uploading) setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const droppedFiles = Array.from(e.dataTransfer.files ?? []);
            if (droppedFiles.length > 0 && !uploading) {
              setTargetAssetForVersion(null);
              void handleFilesUpload(droppedFiles);
            }
          }}
          className={`flex flex-col gap-3 rounded-md border p-4 transition-colors sm:flex-row sm:items-end ${
            dragActive
              ? "border-primary bg-primary/5"
              : "border-border bg-card"
          }`}
        >
          <div className="flex-1 space-y-1.5">
            <Label htmlFor="video-upload-title">
              Asset title{" "}
              {activeFolder !== "all" && activeFolder !== "unfiled"
                ? `(uploading into "${activeFolder}")`
                : ""}
            </Label>
            <Input
              id="video-upload-title"
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              placeholder="Optional title (or drag & drop multiple videos)"
              className="min-h-11"
            />
          </div>
          <div className="w-full space-y-1.5 sm:w-48">
            <Label htmlFor="video-upload-kind">Type</Label>
            <Select value={uploadKind} onValueChange={(value) => setUploadKind(value as "edit" | "file")}>
              <SelectTrigger id="video-upload-kind" className="min-h-11 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="edit">Edit cut</SelectItem>
                <SelectItem value="file">Project file</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            type="button"
            className="min-h-11 gap-2"
            disabled={uploading}
            onClick={() => {
              setTargetAssetForVersion(null);
              fileInputRef.current?.click();
            }}
          >
            <UploadIcon className="size-4" />
            {uploading
              ? `Uploading ${uploadProgress}%`
              : "Upload videos"}
          </Button>
        </div>
      ) : null}

      {uploading ? (
        <RenderBar
          label={
            uploadQueueStatus
              ? `Uploading ${uploadQueueStatus.index}/${uploadQueueStatus.total}: ${uploadQueueStatus.fileName} (${uploadProgress}%)`
              : `Uploading to storage (${uploadProgress}%)`
          }
        />
      ) : null}

      {loading ? (
        <RenderBar label="Loading video cuts" />
      ) : assets.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia>
              <FilmLeader />
            </EmptyMedia>
            <EmptyTitle>No video cuts in this view</EmptyTitle>
            <EmptyDescription>
              Upload a master cut up to 20 GB or stack a new version onto an existing asset.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="divide-y divide-border rounded-md border border-border bg-card">
          {assets.map((asset) => {
            const latest = asset.versions[0];
            if (!latest) return null;
            const actions = asset._perm?.actions ?? [];
            const canUploadNewVersion = actions.includes("upload");
            const canDeleteAsset = actions.includes("delete_deliverable");
            // What may not be deleted (approved, delivered, reviewed) can be archived.
            const canArchiveAsset = actions.includes("archive");
            const canDeleteLatestVersion =
              asset.versions.length > 1 &&
              (latest._perm?.actions.includes("delete_version") ?? false);
            return (
              <div
                key={asset.id}
                data-deliverable={asset.id}
                className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <Link
                  href={`/projects/${encodeURIComponent(projectId)}/videos/${encodeURIComponent(latest.id)}`}
                  className="flex min-w-0 flex-1 items-center gap-3 hover:opacity-90"
                >
                  {asset.assetKind === "reference" ? (
                    <FileIcon className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <FilmIcon className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <div className="min-w-0">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {asset.title}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {asset.assetKind === "reference" ? "Reference" : "Edit"} · v
                      {latest.versionNumber} ({asset.versions.length} version
                      {asset.versions.length === 1 ? "" : "s"}) ·{" "}
                      {latest.transcodeStatus}
                      {latest.isClientVisible ? " · Client visible" : " · Internal"}
                      {asset.isArchived ? " · Archived" : ""}
                    </span>
                  </div>
                </Link>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {latest.reviewStatus ? (
                    <StatusBadge
                      status={REVIEW_STATUS[latest.reviewStatus].tone}
                      label={REVIEW_STATUS[latest.reviewStatus].label}
                    />
                  ) : null}
                  <VersionStack versions={asset.versions} />
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    {formatSize(latest.fileSizeBytes)}
                  </span>

                  {latest._perm?.actions.includes("download") ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        void handleDownloadVersion(latest.id);
                      }}
                    >
                      <DownloadIcon className="size-3.5" />
                      Download
                    </Button>
                  ) : null}

                  {actions.includes("update") && folderNames.length > 0 ? (
                    <Select
                      value={asset.folderName ?? "unfiled"}
                      onValueChange={(val) => {
                        void handleMoveAssetFolder(
                          asset.id,
                          val === "unfiled" ? null : val,
                        );
                      }}
                    >
                      <SelectTrigger className="h-8 w-32 text-xs">
                        <SelectValue placeholder="Folder" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="unfiled">Unfiled</SelectItem>
                        {folderNames.map((fn) => (
                          <SelectItem key={fn} value={fn}>
                            {fn}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}

                  {canUploadNewVersion ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={uploading}
                      onClick={() => {
                        setTargetAssetForVersion(asset);
                        fileInputRef.current?.click();
                      }}
                    >
                      <LayersIcon className="size-3.5" />
                      Upload v{latest.versionNumber + 1}
                    </Button>
                  ) : null}

                  {canDeleteLatestVersion ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={deletingId === latest.id}
                      onClick={() => {
                        void handleDeleteVersion(
                          asset.title,
                          latest.id,
                          latest.versionNumber,
                        );
                      }}
                    >
                      <Trash2Icon className="size-3.5" />
                      Delete v{latest.versionNumber}
                    </Button>
                  ) : null}

                  {asset.isArchived ? (
                    <ActionButton
                      action="unarchive"
                      perm={asset._perm}
                      variant="secondary"
                      size="sm"
                      onPress={() => handleUnarchiveAsset(asset)}
                    >
                      Unarchive
                    </ActionButton>
                  ) : canArchiveAsset ? (
                    confirmArchiveAssetId === asset.id ? (
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={archivingId === asset.id}
                          onClick={() => {
                            void handleArchiveAsset(asset);
                          }}
                        >
                          {archivingId === asset.id ? "Archiving..." : "Confirm archive"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmArchiveAssetId(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmArchiveAssetId(asset.id)}
                      >
                        <ArchiveIcon className="size-3.5" />
                        Archive
                      </Button>
                    )
                  ) : null}

                  {canDeleteAsset ? (
                    confirmDeleteAssetId === asset.id ? (
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={deletingId === asset.id}
                          onClick={() => {
                            void handleDeleteAsset(asset);
                          }}
                        >
                          {deletingId === asset.id ? "Deleting..." : "Confirm"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmDeleteAssetId(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`Delete ${asset.title}`}
                        className="text-muted-foreground hover:text-destructive"
                        onClick={() => setConfirmDeleteAssetId(asset.id)}
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    )
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && list.hasMore ? <LoadMore loading={list.loadingMore} onClick={list.loadMore} /> : null}

      <Dialog open={shareFolderOpen} onOpenChange={setShareFolderOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Share folder &ldquo;{activeFolder}&rdquo;</DialogTitle>
            <DialogDescription>
              Create a review or presentation link for all client-visible assets in this folder.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateFolderShare} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="folder-share-mode">Link mode</Label>
              <Select
                value={shareMode}
                onValueChange={(val) => setShareMode(val as ShareLinkMode)}
              >
                <SelectTrigger id="folder-share-mode" className="min-h-10 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="review">Review (comments &amp; approvals)</SelectItem>
                  <SelectItem value="presentation">Presentation (view-only)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {shareMode === "review" ? (
              <div className="flex flex-wrap gap-4 text-xs">
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={shareCanComment}
                    onChange={(e) => setShareCanComment(e.target.checked)}
                  />
                  Allow comments
                </label>
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={shareCanApprove}
                    onChange={(e) => setShareCanApprove(e.target.checked)}
                  />
                  Allow approvals
                </label>
              </div>
            ) : null}

            <label className="inline-flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={shareCanDownload}
                onChange={(e) => setShareCanDownload(e.target.checked)}
              />
              Allow downloads
            </label>

            <div className="space-y-1.5">
              <Label htmlFor="folder-share-passcode">Passcode (optional)</Label>
              <Input
                id="folder-share-passcode"
                value={sharePasscode}
                onChange={(e) => setSharePasscode(e.target.value)}
                placeholder="4-64 characters"
                className="min-h-10 text-xs"
              />
            </div>

            {generatedShareUrl ? (
              <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 p-2.5">
                <Input
                  readOnly
                  value={generatedShareUrl}
                  className="h-8 text-xs font-mono"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(generatedShareUrl);
                    toast.success("Folder share link copied.");
                  }}
                >
                  <CopyIcon className="size-3.5" />
                  Copy
                </Button>
              </div>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setShareFolderOpen(false)}
              >
                Close
              </Button>
              <Button type="submit" disabled={creatingShare}>
                {creatingShare ? "Creating..." : "Create share link"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
