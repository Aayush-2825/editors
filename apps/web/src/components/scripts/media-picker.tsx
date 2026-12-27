"use client";

/** This project's videos and files, to add to its script by the menu or by `/`. */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { MAX_PAGE_SIZE } from "@repo/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { isNoteFile, type ScriptMedia } from "@/lib/script-media";

/** `footage` is what a shot is linked to: files alone. */
export type PickKind = "video" | "image" | "file" | "footage";

const TITLE: Record<PickKind, string> = { video: "Add a video", image: "Add a picture", file: "Add a file", footage: "Link footage" };
const ROW = "flex min-h-9 w-full items-center gap-2 px-2 text-left text-body-sm text-fg-primary hover:bg-raised pointer-coarse:min-h-11";

export function MediaPicker({
  projectId,
  kind,
  onPick,
  onClose,
}: {
  projectId: string;
  kind: PickKind;
  onPick: (item: Exclude<ScriptMedia, { type: "folder" }>) => void;
  onClose: () => void;
}) {
  const [folder, setFolder] = React.useState<string | null>(null);
  const isVideo = kind === "video";
  const videos = useQuery({
    queryKey: ["script-picker", projectId, "edited"],
    queryFn: ({ signal }) => api.listEdited(projectId, { limit: MAX_PAGE_SIZE }, signal),
    enabled: isVideo,
    staleTime: 0,
  });
  const raw = useQuery({
    queryKey: ["script-picker", projectId, "raw", folder],
    queryFn: ({ signal }) => api.listRaw(projectId, { ...(folder ? { folderId: folder } : {}), limit: MAX_PAGE_SIZE / 2 }, signal),
    enabled: !isVideo,
    staleTime: 0,
  });
  const list = isVideo ? videos : raw;
  const pick = (item: Exclude<ScriptMedia, { type: "folder" }>) => {
    onPick(item);
    onClose();
  };
  const files = raw.data?.files.filter((file) => kind !== "image" || file.mimeType.startsWith("image/")) ?? [];
  const cut = list.data?.nextCursor ? <p className="text-caption text-fg-muted">Only the newest are listed.</p> : null;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent flat title={TITLE[kind]}>
        {list.error ? (
          <ErrorState flat message={errorCopy(list.error, "Could not load the project's media.")} onRetry={() => void list.refetch()} />
        ) : !list.data ? (
          <SkeletonRows />
        ) : (
          <ul className="flex max-h-96 flex-col overflow-y-auto">
            {isVideo ? (
              videos.data!.items.map((video) => (
                <li key={video.deliverableId}>
                  <button
                    type="button"
                    className={ROW}
                    disabled={!video.versionId}
                    onClick={() => pick({ type: "video", projectId, deliverableId: video.deliverableId, versionId: video.versionId! })}
                  >
                    <span className="min-w-0 flex-1 truncate">{video.name}</span>
                    <span className="text-fg-muted">{video.versionNumber ? `v${video.versionNumber}` : "Planned"}</span>
                  </button>
                </li>
              ))
            ) : (
              <>
                {folder ? (
                  <li>
                    <button type="button" className={ROW} onClick={() => setFolder(raw.data!.path.at(-2)?.id ?? null)}>
                      Up one folder
                    </button>
                  </li>
                ) : null}
                {raw.data!.folders.map((row) => (
                  <li key={row.id}>
                    <button type="button" className={ROW} onClick={() => setFolder(row.id)}>
                      {`Folder: ${row.name}`}
                    </button>
                  </li>
                ))}
                {files.map((file) => (
                  <li key={file.id}>
                    <button
                      type="button"
                      className={ROW}
                      onClick={() =>
                        pick({ type: "file", projectId, fileId: file.id, isPicture: file.mimeType.startsWith("image/"), isNote: isNoteFile(file.name, file.sizeBytes) })
                      }
                    >
                      <span className="min-w-0 flex-1 truncate">{file.name}</span>
                    </button>
                  </li>
                ))}
              </>
            )}
            {(isVideo ? videos.data!.items.length : files.length + raw.data!.folders.length) === 0 ? (
              <li className="px-2 py-3 text-body-sm text-fg-muted">Nothing here to add.</li>
            ) : null}
          </ul>
        )}
        {cut}
        <div className="flex justify-end">
          <Button flat onClick={onClose}>
            Cancel
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
