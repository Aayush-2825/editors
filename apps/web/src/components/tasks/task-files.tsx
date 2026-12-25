"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { kindOfFile } from "@/components/production/raw-file-look";
import { useUploadQueue } from "@/components/uploads/uploads-provider";
import { ErrorState, IconButton, LoadMore, SectionHeader, SkeletonRows, useToast } from "@/components/ui";
import { api, type Perm, type WorkspaceTaskRow } from "@/lib/api-client";
import { fileSize } from "@/lib/file-size";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { locked, offers } from "@/lib/perm";
import { pickFiles } from "@/lib/pick-files";
import { errorCopy } from "@/lib/reason-copy";
import { saveFiles } from "@/lib/save-files";
import { useCursorList } from "@/lib/use-cursor-list";
import { getTaskFileUrl, pageTaskFiles, type TaskFile } from "./inspector-api";

const filesOf = (page: { files: TaskFile[] }) => page.files;

interface TaskFilesProps {
  task: WorkspaceTaskRow;
  /** Why nothing can be added in a workspace that is read-only. */
  readOnly: string;
}

/**
 * The files added to a task. They are files of its project, so they need the project's
 * `view_project_files`: someone who has only the task is not told that there are any.
 */
export function TaskFiles({ task, readOnly }: TaskFilesProps) {
  const project = useQuery({ queryKey: ["project", task.projectId], queryFn: () => api.getProject(task.projectId) });
  const perm = project.data?.project._perm;
  return perm?.actions.includes("view_project_files") ? <Files task={task} perm={perm} readOnly={readOnly} /> : null;
}

function Files({ task: { id, title, projectId, projectName, systemCategory }, perm, readOnly }: TaskFilesProps & { perm: Perm }) {
  const headingId = React.useId();
  const { push } = useToast();
  const uploads = useUploadQueue();
  const list = useCursorList({
    // Below the raw files of the project, which are read again when an upload has arrived.
    queryKey: ["raw", projectId, "task", id],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => pageTaskFiles(projectId, id, cursor, signal),
    itemsOf: filesOf,
  });
  const isClosed = systemCategory === "delivered" || systemCategory === "archived";

  const add = (files: File[]) =>
    uploads?.add(
      files.map((file) => ({
        file,
        place: `${projectName} / ${title}`,
        target: () => ({ intent: "project_file" as const, projectId, taskId: id, projectFileKind: kindOfFile(file.name) }),
      })),
    );
  const download = async (file: TaskFile) => {
    try {
      const { url } = await getTaskFileUrl(projectId, file.id);
      saveFiles([{ url, fileName: file.name }]);
    } catch (error) {
      push({ message: errorCopy(error, "Could not start download."), tone: "urgent" });
    }
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <SectionHeader
        id={headingId}
        level={3}
        title="Files"
        action={
          uploads && offers(perm, "upload")
            ? {
                label: "Add files",
                onClick: () => pickFiles({ multiple: true }, add),
                disabledReason: locked(perm, "upload") ? readOnly : isClosed ? "Reopen or restore the task to add files." : undefined,
              }
            : undefined
        }
      />
      {list.error && !list.first ? (
        <ErrorState flat message={errorCopy(list.error, "Could not load the files.")} onRetry={() => void list.reload()} />
      ) : list.loading ? (
        <SkeletonRows />
      ) : list.items.length === 0 ? (
        <p className="text-body-sm text-fg-secondary">No files yet.</p>
      ) : (
        <ul aria-label="Files" className="divide-y divide-subtle">
          {list.items.map((file) => (
            <li key={file.id} className="flex items-center gap-2 py-1">
              <div className="min-w-0 flex-1">
                <p className="truncate text-body-sm text-fg-primary">{file.name}</p>
                <p className="truncate text-caption text-fg-muted">
                  {[fileSize(file.sizeBytes), file.uploadedByName].filter(Boolean).join(" · ")}
                </p>
              </div>
              <IconButton label={`Download ${file.name}`} icon={<DownloadIcon strokeWidth={ICON_STROKE} />} onClick={() => void download(file)} />
            </li>
          ))}
        </ul>
      )}
      {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
    </section>
  );
}
