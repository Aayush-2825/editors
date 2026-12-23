"use client";

import { useQuery } from "@tanstack/react-query";
import { ActionButton, Dialog, DialogContent, ErrorState, SkeletonRows, useToast } from "@/components/ui";
import { api, type VideoVersionRow } from "@/lib/api-client";
import { fileSize } from "@/lib/file-size";
import { errorCopy } from "@/lib/reason-copy";
import { useVideoChange } from "./use-edited";

const STATE: Record<VideoVersionRow["transcodeStatus"], string> = {
  uploading: "Uploading",
  queued: "Waiting to be processed",
  processing: "Processing",
  ready: "Ready",
  failed: "Could not be processed",
};

export interface VersionsDialogProps {
  projectId: string;
  video: { name: string; versionId: string };
  onClose: () => void;
}

/** Every version of a video with its size and state, to download one or to delete one of several. */
export function VersionsDialog({ projectId, video, onClose }: VersionsDialogProps) {
  const { push } = useToast();
  const { changeNow } = useVideoChange(projectId);
  const detail = useQuery({
    queryKey: ["edited", projectId, "versions", video.versionId],
    queryFn: () => api.getVideoVersionDetail(video.versionId),
  });
  const versions = detail.data && "asset" in detail.data ? detail.data.versions : undefined;
  const ordered = versions ? [...versions].sort((a, b) => b.versionNumber - a.versionNumber) : [];

  const download = async (versionId: string) => {
    try {
      const { downloadUrl } = await api.getVideoDownloadUrl(versionId);
      window.open(downloadUrl, "_blank", "noopener,noreferrer");
    } catch (error) {
      push({ message: errorCopy(error, "Could not start download."), tone: "urgent" });
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent flat title={`Versions of ${video.name}`}>
        {detail.error ? (
          <ErrorState flat message={errorCopy(detail.error, "Could not load the versions.")} onRetry={() => void detail.refetch()} />
        ) : !versions ? (
          <SkeletonRows />
        ) : (
          <ul aria-label="Versions" className="divide-y divide-subtle">
            {ordered.map((version, index) => (
              <li key={version.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-body-sm text-fg-primary">{`Version ${version.versionNumber}`}</p>
                  <p className="flex flex-wrap gap-x-3 text-caption text-fg-muted">
                    <span>{new Date(version.createdAt).toLocaleDateString("en-GB", { dateStyle: "medium" })}</span>
                    <span>{fileSize(version.fileSizeBytes)}</span>
                    <span>{STATE[version.transcodeStatus]}</span>
                    <span>{version.isClientVisible ? "Client visible" : "Internal"}</span>
                  </p>
                </div>
                <ActionButton
                  flat
                  size="sm"
                  variant="ghost"
                  action="download"
                  perm={version._perm}
                  aria-label={`Download version ${version.versionNumber}`}
                  onPress={() => download(version.id)}
                >
                  Download
                </ActionButton>
                {/* Only the newest, and never the last one: that is deleting the video. */}
                {index === 0 && ordered.length > 1 ? (
                  <ActionButton
                    flat
                    size="sm"
                    variant="ghost"
                    action="delete_version"
                    perm={version._perm}
                    confirmLabel={`Delete version ${version.versionNumber}`}
                    onPress={async () => {
                      await changeNow(() => api.deleteVideoVersion(version.id), "Version deleted.", "Could not delete version.");
                      // The page holds this version as the one to open.
                      onClose();
                    }}
                  >
                    {`Delete version ${version.versionNumber}`}
                  </ActionButton>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
