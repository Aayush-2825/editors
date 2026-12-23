"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { onSessionBoundary } from "@/lib/session-boundary";
import { isOpen, UploadQueue } from "@/lib/upload-queue";
import type { UploadTarget } from "@/lib/video-upload";

const UploadsContext = React.createContext<UploadQueue | null>(null);

/** Many files arrive together; the lists are read once for all of them. */
const REFRESH_AFTER_MS = 1500;

/** Above the pages, so that an upload outlives the page it was started on, but not the session. */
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

  React.useEffect(() => onSessionBoundary(() => queue.reset()), [queue]);
  React.useEffect(() => {
    // The browser asks before it closes a tab that is still uploading.
    const warn = (event: BeforeUnloadEvent) => {
      if (queue.getSnapshot().rows.some(isOpen)) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [queue]);

  return <UploadsContext.Provider value={queue}>{children}</UploadsContext.Provider>;
}

/** Null on a page without the provider, such as a sign-in page. */
export const useUploadQueue = () => React.useContext(UploadsContext);
