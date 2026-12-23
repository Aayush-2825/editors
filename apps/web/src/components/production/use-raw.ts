"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RAW_BATCH_LIMIT } from "@repo/shared";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useToast } from "@/components/ui";
import { api, type Perm, type RawFileRow, type RawFolderRow, type RawListResponse } from "@/lib/api-client";
import { plural } from "@/lib/hierarchy";
import { offers } from "@/lib/perm";
import { errorCopy } from "@/lib/reason-copy";

/** A folder or a file, with a key that is its own among both. */
export type RawEntry = { key: string } & ({ kind: "folder"; row: RawFolderRow } | { kind: "file"; row: RawFileRow });

export const entriesOf = (folders: readonly RawFolderRow[], files: readonly RawFileRow[]): RawEntry[] => [
  ...folders.map((row) => ({ kind: "folder" as const, key: `folder:${row.id}`, row })),
  ...files.map((row) => ({ kind: "file" as const, key: `file:${row.id}`, row })),
];

/** `Day 1`, or `3 items`. */
export const nameOf = (entries: readonly RawEntry[]) =>
  entries.length === 1 ? entries[0]!.row.name : plural(entries.length, "item");

const URL_STATE = {
  folder: parseAsString,
  /** `all`, `me`, `none` or a member id. */
  owner: parseAsString,
  raw: parseAsStringLiteral(["grid", "list"]).withDefault("grid"),
};

/**
 * On a project, who may name an assignee, which is who may ask whose the footage is. The server
 * checks `assign_raw` for that and never lists it there; `assign` has the same rule (`@repo/authz`).
 */
export const ASSIGNS = "assign";

/**
 * Where one is in the raw tree and whose items one sees, all of it in the address. For
 * someone who works here but assigns nothing, an editor, "whose" is "me" until they
 * choose, if anything is assigned to them; `owner` is undefined until that is known.
 */
export function useRawPlace(projectId: string, perm: Perm, limited: boolean) {
  const [url, setUrl] = useQueryStates(URL_STATE);
  const asks = !limited && url.owner === null && !offers(perm, ASSIGNS);
  const mine = useQuery({
    queryKey: ["raw", projectId, "mine"],
    queryFn: ({ signal }) => api.listRaw(projectId, { owner: "me", limit: 10 }, signal),
    enabled: asks,
  });
  const hasOwn = (page: RawListResponse) => page.folders.length + page.files.length > 0;
  const byDefault = !asks || mine.isError ? "all" : mine.data && (hasOwn(mine.data) ? "me" : "all");
  return { ...url, owner: limited ? "all" : (url.owner ?? byDefault), setUrl };
}

const chunks = <T,>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

export async function moveEntries(projectId: string, entries: readonly RawEntry[], folderId: string | null) {
  const files = entries.filter((entry) => entry.kind === "file");
  for (const batch of chunks(files, RAW_BATCH_LIMIT)) {
    await api.moveRawFiles(projectId, batch.map(({ row }) => ({ id: row.id, expectedRowVersion: row.rowVersion })), folderId);
  }
  for (const { kind, row } of entries) {
    if (kind === "folder") await api.moveRawFolder(projectId, row.id, { parentId: folderId, expectedRowVersion: row.rowVersion });
  }
}

export async function assignEntries(projectId: string, entries: readonly RawEntry[], add: string[], remove: string[]) {
  for (const batch of chunks(entries, RAW_BATCH_LIMIT)) {
    await api.assignRaw(projectId, { targets: batch.map(({ kind, row }) => ({ kind, id: row.id })), add, remove });
  }
}

/** Does something to the raw items of a project, says so, and reads them again. Rejects with what went wrong. */
export function useRawChange(projectId: string) {
  const client = useQueryClient();
  const { push } = useToast();
  const refresh = () => void client.invalidateQueries({ queryKey: ["raw", projectId] });
  const change = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      push({ message: done, tone: "success" });
    } finally {
      refresh();
    }
  };
  /** For what has no dialog to show a refusal in. */
  const changeNow = (work: () => Promise<unknown>, done: string) =>
    change(work, done).catch((error: unknown) => push({ message: errorCopy(error), tone: "urgent" }));
  return { change, changeNow, refresh };
}
