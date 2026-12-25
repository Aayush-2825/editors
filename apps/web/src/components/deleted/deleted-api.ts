/** Recently deleted (HUB3b): the two lists, bringing one back, and why it could not be. */
import { ApiClientError, apiRequest } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";

export type DeletedKind = "project" | "project_container" | "deliverable" | "version" | "project_file" | "raw_folder";

export interface DeletedItem {
  kind: DeletedKind;
  id: string;
  name: string;
  deletedAt: string;
  purgeAfter: string;
  /** Null for someone who has left the workspace. */
  deletedBy: { id: string; name: string } | null;
}

const WORKSPACE = "/api/v1/workspace";
const at = encodeURIComponent;

/**
 * Newest first. A project's list has what was deleted from it; the workspace's, which only
 * managers may ask for, the projects themselves and the folders above them. A page can hold
 * fewer items than were asked for, or none, and still have one after it.
 */
export const pageDeleted = (projectId: string | undefined, cursor: string | undefined, signal?: AbortSignal) =>
  apiRequest<{ items: DeletedItem[]; nextCursor: string | null }>(
    `${WORKSPACE}${projectId === undefined ? "" : `/projects/${at(projectId)}`}/deleted?${new URLSearchParams({ limit: "50", ...(cursor ? { cursor } : {}) })}`,
    { signal },
  );

const PATH: Record<DeletedKind, (id: string, projectId: string) => string> = {
  project: (id) => `projects/${at(id)}`,
  project_container: (id) => `hierarchy/containers/${at(id)}`,
  deliverable: (id) => `videos/assets/${at(id)}`,
  version: (id) => `videos/versions/${at(id)}`,
  project_file: (id, projectId) => `projects/${at(projectId)}/raw/files/${at(id)}`,
  raw_folder: (id, projectId) => `projects/${at(projectId)}/raw/folders/${at(id)}`,
};

export const restoreDeleted = ({ kind, id }: DeletedItem, projectId = "") =>
  apiRequest<{ restored: true }>(`${WORKSPACE}/${PATH[kind](id, projectId)}/restore`, { method: "POST" });

/** Every reason behind `RESTORE_CONFLICT`: one code, so the sentence itself says which it is. */
export const RESTORE_REASONS = [
  "This folder cannot be restored: the client has too many folders.",
  "This folder cannot be restored: the project has too many folders.",
  "This folder cannot be restored: a folder of that name is in its place.",
  "This item cannot be restored: its project was removed.",
  "This item cannot be restored: the video it belongs to was removed.",
] as const;

/** Only a sentence of the list above is ever shown; anything else the server says is not. */
export function restoreErrorCopy(error: unknown): string {
  const known = error instanceof ApiClientError && RESTORE_REASONS.find((reason) => reason === error.message);
  return known || errorCopy(error, "Could not restore this. Try again.");
}

/** What is deleted counts against the storage until it is purged. Needs `view_billing`. */
export const getDeletedBytes = async (signal?: AbortSignal) =>
  (await apiRequest<{ deletedBytes: number }>(`${WORKSPACE}/billing`, { signal })).deletedBytes;
