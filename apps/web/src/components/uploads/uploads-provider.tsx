"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FolderDownload } from "@/lib/raw-download";
import { onSessionBoundary } from "@/lib/session-boundary";
import { isOpen, UploadQueue } from "@/lib/upload-queue";
import type { UploadTarget } from "@/lib/video-upload";

const UploadsContext = React.createContext<UploadQueue | null>(null);
const DownloadContext = React.createContext<FolderDownload | null>(null);

/** Many files arrive together; the lists are read once for all of them. */
const REFRESH_AFTER_MS = 1500;

/** Above the pages, so that an upload, or a folder on its way to the disk, outlives the page it was started on, but not the session. */
export function UploadsProvider({ children }: { children: React.ReactNode }) {
  const client = useQueryClient();
  const [queue] = React.useState(() => {
    const stale = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    return new UploadQueue(({ intent, projectId }: UploadTarget) => {
      stale.add(JSON.stringify([intent === "project_file" ? "raw" : "edited", projectId]));
      timer ??= setTimeout(() => {
        timer = undefined;
        for (const key of stale) void client.invalidateQueries({ queryKey: JSON.parse(key) as string[] });
        stale.clear();
      }, REFRESH_AFTER_MS);
    });
  });

  const [download] = React.useState(() => new FolderDownload());

  React.useEffect(
    () =>
      onSessionBoundary(() => {
        queue.reset();
        download.reset();
      }),
    [queue, download],
  );
  React.useEffect(() => {
    // The browser asks before it closes a tab that is still uploading or downloading.
    const warn = (event: BeforeUnloadEvent) => {
      if (queue.getSnapshot().rows.some(isOpen) || download.isActive()) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [queue, download]);

  return (
    <UploadsContext.Provider value={queue}>
      <DownloadContext.Provider value={download}>{children}</DownloadContext.Provider>
    </UploadsContext.Provider>
  );
}

/** Null on a page without the provider, such as a sign-in page. */
export const useUploadQueue = () => React.useContext(UploadsContext);
/** Null where `useUploadQueue` is. */
export const useFolderDownload = () => React.useContext(DownloadContext);
