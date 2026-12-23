"use client";

import * as React from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { FolderIcon } from "lucide-react";
import { RAW_FOLDER_LIMITS } from "@repo/shared";
import { MoveTreeDialog } from "@/components/hierarchy/move-tree-dialog";
import { Button, Checkbox, Dialog, DialogContent, ErrorState, Field, FormDialog, Input, SkeletonRows, type TreeNode } from "@/components/ui";
import { api, type RawFileRow, type RawFolderRow } from "@/lib/api-client";
import { fileSize } from "@/lib/file-size";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { offers } from "@/lib/perm";
import { errorCopy } from "@/lib/reason-copy";
import { roleLabel } from "@/lib/role-label";
import { RawFilePicture } from "./raw-file-look";
import { nameOf, type RawEntry } from "./use-raw";

const ROOT = "root";

export interface RawMoveDialogProps {
  projectId: string;
  entries: readonly RawEntry[];
  path: readonly { id: string }[];
  onMove: (folderId: string | null) => Promise<unknown>;
  onClose: () => void;
}

export function RawMoveDialog({ projectId, entries, path, onMove, onClose }: RawMoveDialogProps) {
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set([ROOT, ...path.map((step) => step.id)]));
  const ids = [...open];
  const levels = useQueries({
    queries: ids.map((id) => ({
      queryKey: ["raw", projectId, "level", id],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.listRaw(projectId, { folderId: id === ROOT ? undefined : id, limit: 10 }, signal),
    })),
    combine: (results) => new Map(results.flatMap(({ data }, index) => (data ? [[ids[index]!, data.folders] as const] : []))),
  });
  const moved = new Set(entries.map(({ row }) => row.id));
  /** A folder needs a level of its own below the one it goes to. */
  const deepest = RAW_FOLDER_LIMITS.depth - (entries.some(({ kind }) => kind === "folder") ? 1 : 0);
  const known = new Map<string, RawFolderRow>();

  const nodesOf = (folderId: string, depth: number): TreeNode[] | undefined =>
    levels
      .get(folderId)
      ?.filter((folder) => !moved.has(folder.id) && depth <= deepest)
      .map((folder) => {
        known.set(folder.id, folder);
        const deeper = folder.counts.folders > 0 && depth < deepest;
        return {
          id: folder.id,
          label: folder.name,
          icon: <FolderIcon strokeWidth={ICON_STROKE} />,
          hasChildren: deeper,
          children: deeper ? (open.has(folder.id) ? nodesOf(folder.id, depth + 1) : undefined) : [],
        };
      });
  const nodes = [{ id: ROOT, label: "Raw", hasChildren: true, children: nodesOf(ROOT, 1) }];

  return (
    <MoveTreeDialog
      title={`Move ${nameOf(entries)}`}
      description="Choose a folder of this project."
      nodes={nodes}
      open={open}
      onOpenChange={setOpen}
      here={path.at(-1)?.id ?? ROOT}
      // An assignment on a folder reaches everything below it (FH §8).
      noteOf={(target) => {
        const owners = known.get(target)?.owners.map((owner) => owner.name) ?? [];
        if (owners.length === 0) return null;
        return `${owners.join(", ")} ${owners.length === 1 ? "has" : "have"} this folder and can open what you move here.`;
      }}
      onMove={(target) => onMove(target === ROOT ? null : target)}
      onClose={onClose}
    />
  );
}

/** As many as the server names at once. */
const NAMED = 50;

export interface OwnersDialogProps {
  projectId: string;
  entries: readonly RawEntry[];
  onSave: (add: string[], remove: string[]) => Promise<unknown>;
  onClose: () => void;
}

/** Who has these items. A box is mixed when only some of them are that person's. */
export function OwnersDialog({ projectId, entries, onSave, onClose }: OwnersDialogProps) {
  const [search, setSearch] = React.useState("");
  const q = React.useDeferredValue(search.trim());
  const people = useQuery({
    queryKey: ["raw", projectId, "assignees", q],
    queryFn: ({ signal }) => api.listRawAssignees(projectId, q ? { q } : {}, signal),
    placeholderData: (previous) => previous,
  });
  const [changes, setChanges] = React.useState<ReadonlyMap<string, boolean>>(new Map());

  const own = entries.flatMap(({ row }) => (row.ownersFrom === null ? row.owners : []));
  const countOf = (memberId: string) => own.filter((owner) => owner.memberId === memberId).length;
  const listed = people.data?.assignees ?? [];
  // Someone who has it already can always be taken out, wherever they stand in the list.
  const missing = q ? [] : own.filter((owner) => !listed.some((person) => person.memberId === owner.memberId));
  const shown = [...new Map([...missing, ...listed].map((person) => [person.memberId, person])).values()];
  const chosen = (wanted: boolean) =>
    [...changes].filter(([id, value]) => value === wanted && countOf(id) !== (wanted ? entries.length : 0)).map(([id]) => id);
  const add = chosen(true);
  const remove = chosen(false);

  const [only] = entries;
  const inherited = entries.filter(({ row }) => row.ownersFrom !== null);
  const note =
    inherited.length === 0
      ? undefined
      : entries.length === 1
        ? `Now ${only!.row.owners.map((owner) => owner.name).join(", ")}, from ${only!.row.ownersFrom!.name}. Whoever you choose here takes their place.`
        : "Some have their owners from a folder above. Whoever you choose here takes their place.";

  return (
    <FormDialog
      title={`Owners of ${nameOf(entries)}`}
      description={note}
      submitLabel="Save"
      ready={add.length + remove.length > 0}
      onSubmit={() => onSave(add, remove)}
      onClose={onClose}
    >
      {q || listed.length >= NAMED ? (
        <Field label="Find a person">
          {(id) => <Input flat id={id} value={search} autoComplete="off" onChange={(event) => setSearch(event.target.value)} />}
        </Field>
      ) : null}
      {people.error ? (
        <ErrorState flat message={errorCopy(people.error, "Could not load the people of this project.")} onRetry={() => void people.refetch()} />
      ) : !people.data ? (
        <SkeletonRows />
      ) : shown.length === 0 ? (
        <p className="text-body-sm text-fg-secondary">{q ? "Nobody here has that name." : "Nobody is in this project yet."}</p>
      ) : (
        <ul aria-label="People" className="max-h-64 overflow-y-auto">
          {shown.map(({ memberId, name, role }) => {
            const count = countOf(memberId);
            const checked = changes.get(memberId) ?? (count === 0 ? false : count === entries.length ? true : "indeterminate");
            return (
              <li key={memberId}>
                <label className="flex min-h-row-flat items-center gap-3 px-1 text-body-sm pointer-coarse:min-h-11">
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(next) => setChanges((current) => new Map(current).set(memberId, next === true))}
                  />
                  <span className="min-w-0 flex-1 truncate text-fg-primary">{name}</span>
                  <span className="shrink-0 text-fg-muted">{roleLabel(role)}</span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </FormDialog>
  );
}

export interface RawFileDialogProps {
  projectId: string;
  file: RawFileRow;
  onDownload: () => void;
  onClose: () => void;
}

/** Plays or shows a file, as far as a browser can. */
export function RawFileDialog({ projectId, file, onDownload, onClose }: RawFileDialogProps) {
  const playback = useQuery({
    queryKey: ["raw", projectId, "playback", file.id],
    queryFn: ({ signal }) => api.getRawFileUrl(projectId, file.id, "playback", signal),
    // The address is signed for a quarter of an hour.
    staleTime: 10 * 60_000,
    retry: false,
  });
  const { url, mimeType = "" } = playback.data ?? {};
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        flat
        className="max-w-4xl"
        title={file.name}
        description={fileSize(file.sizeBytes)}
        footer={
          offers(file._perm, "download") ? (
            <Button flat variant="primary" onClick={onDownload}>
              Download
            </Button>
          ) : null
        }
      >
        {url && mimeType.startsWith("video/") ? (
          <video src={url} controls aria-label={file.name} className="max-h-96 w-full bg-media-stage" />
        ) : url && mimeType.startsWith("audio/") ? (
          <audio src={url} controls aria-label={file.name} className="w-full" />
        ) : url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={file.name} className="max-h-96 w-full object-contain" />
        ) : playback.isPending ? (
          <SkeletonRows />
        ) : (
          <>
            <RawFilePicture file={file} />
            <p className="pt-3 text-body-sm text-fg-secondary">{errorCopy(playback.error, "There is no preview of this file.")}</p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
