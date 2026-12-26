"use client";

import * as React from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { AudioLinesIcon, FolderIcon } from "lucide-react";
import { RAW_FOLDER_LIMITS } from "@repo/shared";
import { MoveTreeDialog } from "@/components/hierarchy/move-tree-dialog";
import { CaptionTracks, type CaptionTrack } from "@/components/review/captions";
import { Button, Checkbox, Dialog, DialogContent, ErrorState, Field, FormDialog, Input, Skeleton, SkeletonRows, formatTimecode, type TreeNode } from "@/components/ui";
import { api, ApiClientError, type RawFileRow, type RawFolderRow } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { fileSize } from "@/lib/file-size";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { offers } from "@/lib/perm";
import { errorCopy } from "@/lib/reason-copy";
import { roleLabel } from "@/lib/role-label";
import { isPicture, isSound, mayPlay, playerOf, RawFilePicture, typeOf } from "./raw-file-look";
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

/** Where a file stands among those of its folder that one may see. */
export interface RawFileSteps {
  /** "2 of 14". */
  position: string;
  /** Left out at that end of the folder. */
  onPrevious?: () => void;
  onNext?: () => void;
  isLoadingNext: boolean;
}

export interface RawFileDialogProps {
  projectId: string;
  file: RawFileRow;
  /** Left out for a file that is alone. */
  steps?: RawFileSteps;
  onDownload: () => void;
  onClose: () => void;
  /** Caption files of a video. The API has none yet; the browser's player offers them when there are. */
  captions?: readonly CaptionTrack[];
}

/** Plays or shows a file, as far as a browser can. The arrows go to the files beside it. */
export function RawFileDialog({ projectId, file, steps, onDownload, onClose, captions }: RawFileDialogProps) {
  const canDownload = offers(file._perm, "download");
  const onKeyDown = (event: React.KeyboardEvent) => {
    // A player has its own use for the arrows, and so has the browser with a modifier.
    if (event.target instanceof HTMLMediaElement || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const step = event.key === "ArrowLeft" ? steps?.onPrevious : event.key === "ArrowRight" ? steps?.onNext : undefined;
    if (!step) return;
    event.preventDefault();
    step();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        flat
        className={isSound(file.name) ? "max-w-xl" : "max-w-4xl"}
        title={file.name}
        description={fileSize(file.sizeBytes)}
        onKeyDown={onKeyDown}
        footer={
          steps || canDownload ? (
            <>
              {steps ? (
                <div className="mr-auto flex items-center gap-2">
                  <Button flat inert={!steps.onPrevious} onClick={steps.onPrevious}>
                    Previous
                  </Button>
                  <Button flat inert={!steps.onNext} loading={steps.isLoadingNext} onClick={steps.onNext}>
                    Next
                  </Button>
                  <p role="status" className="text-body-sm text-fg-secondary">
                    <span className="sr-only">{`${file.name}, `}</span>
                    {steps.position}
                  </p>
                </div>
              ) : null}
              {canDownload ? (
                <Button flat variant="primary" onClick={onDownload}>
                  Download
                </Button>
              ) : null}
            </>
          ) : null
        }
      >
        <RawFileView key={file.id} projectId={projectId} file={file} captions={captions} />
      </DialogContent>
    </Dialog>
  );
}

/** Sound has nothing to look at: one line with an icon and the player. */
const AudioStrip = ({ children }: { children: React.ReactNode }) => (
  <div data-audio-strip="" className="flex min-h-15 items-center gap-3 border border-subtle bg-surface px-4 py-2">
    <AudioLinesIcon
      data-glyph="sound"
      aria-hidden="true"
      strokeWidth={ICON_STROKE}
      className="size-6 shrink-0 text-fg-secondary"
    />
    {children}
  </div>
);

const STAGE = "aspect-video w-full bg-media-stage object-contain";

function RawFileView({ projectId, file, captions }: Pick<RawFileDialogProps, "projectId" | "file" | "captions">) {
  // The one it was opened with: the list signs a new address each time it is read.
  const [poster, setPoster] = React.useState(isPicture(file.name) ? file.media.posterUrl : null);
  const [wantsOriginal, setWantsOriginal] = React.useState(poster === null);
  // Of an address, not of the file: a new address starts afresh.
  const [loadedUrl, setLoadedUrl] = React.useState<string | null>(null);
  const [brokenUrl, setBrokenUrl] = React.useState<string | null>(null);
  const [hasRetried, setHasRetried] = React.useState(false);
  const [isRetrying, setIsRetrying] = React.useState(false);
  const isPlayable = mayPlay(file);
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["raw", projectId, "playback", file.id],
    queryFn: ({ signal }) => api.getRawFileUrl(projectId, file.id, "playback", signal),
    enabled: wantsOriginal && isPlayable,
    // The address is signed for a quarter of an hour. A new one would start a player again.
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const player = playerOf(data?.mimeType);
  const isBroken = data !== undefined && data.url === brokenUrl;
  const url = wantsOriginal && player && !isBroken ? data?.url : undefined;
  const isWaiting = wantsOriginal && isPlayable && !url && (isRetrying || (!data && !error) || (isBroken && isFetching));
  const isRefused = error instanceof ApiClientError && error.code === "MEDIA_UNAVAILABLE";

  const retry = async () => {
    setIsRetrying(true);
    const { isSuccess } = await refetch();
    // The same address again is worth another try too.
    if (isSuccess) setBrokenUrl(null);
    setIsRetrying(false);
  };
  /** Most likely the address has expired, so a new one is asked for, once. */
  const onBroken = () => {
    setBrokenUrl(url ?? null);
    if (hasRetried || isFetching) return;
    setHasRetried(true);
    void retry();
  };

  let shown: React.ReactNode;
  if (url && player === "video") {
    shown = (
      <video src={url} controls aria-label={file.name} onError={onBroken} className={STAGE}>
        <CaptionTracks tracks={captions} />
      </video>
    );
  } else if (url && player === "audio") {
    shown = (
      <AudioStrip>
        <audio src={url} controls aria-label={file.name} onError={onBroken} className="flat-player h-11 min-w-0 flex-1" />
      </AudioStrip>
    );
  } else if (url || poster) {
    const isCovered = poster !== null && loadedUrl !== url;
    shown = (
      <>
        {poster && (isCovered || !url) ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={poster}
            alt={file.name}
            onError={() => {
              setPoster(null);
              setWantsOriginal(true);
            }}
            className={STAGE}
          />
        ) : null}
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={url}
            alt={file.name}
            onLoad={() => setLoadedUrl(url)}
            onError={onBroken}
            className={cn(STAGE, isCovered && "hidden")}
          />
        ) : null}
      </>
    );
  } else if (isWaiting && (isPicture(file.name) || !file.media.posterUrl)) {
    shown = (
      <div aria-busy="true">
        <Skeleton className={isSound(file.name) ? "h-15 w-full" : "aspect-video w-full"} />
        <span className="sr-only">Loading</span>
      </div>
    );
  } else {
    shown = isSound(file.name) ? (
      <AudioStrip>
        <span className="min-w-0 truncate text-body-sm text-fg-secondary tabular-nums">
          {[typeOf(file.name), file.media.durationMs && formatTimecode(file.media.durationMs)].filter(Boolean).join(" · ")}
        </span>
      </AudioStrip>
    ) : (
      <RawFilePicture file={file} />
    );
  }

  return (
    <>
      {shown}
      {!wantsOriginal || url || isWaiting ? null : !isPlayable || isRefused || (data && !player) ? (
        <p className="pt-3 text-body-sm text-fg-secondary">
          {poster ? "The original cannot be shown here." : "There is no preview of this file."}
        </p>
      ) : (
        <ErrorState
          flat
          message={error ? errorCopy(error, "Could not load this file.") : "This file could not be shown."}
          onRetry={() => void retry()}
        />
      )}
      {poster ? (
        <div className="flex items-center gap-3 pt-3">
          <Button flat onClick={() => setWantsOriginal(!wantsOriginal)}>
            {wantsOriginal ? "View preview" : "View original"}
          </Button>
          {isWaiting || (url && loadedUrl !== url) ? (
            <p className="text-body-sm text-fg-secondary">Loading the original</p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
