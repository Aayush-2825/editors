"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { MAX_PAGE_SIZE } from "@repo/shared";
import { NameDialog } from "@/components/hierarchy/name-dialog";
import { useWorkspaceSession } from "@/components/providers";
import { useFolderDownload, useUploadQueue } from "@/components/uploads/uploads-provider";
import {
  ActionMenu,
  Breadcrumbs,
  Button,
  EmptyState,
  ErrorState,
  FilterBar,
  FormDialog,
  InlineSelect,
  LoadMore,
  MediaGlyph,
  MediaGrid,
  MediaItem,
  OwnerStack,
  permMenu,
  Row,
  RowList,
  Section,
  SkeletonRows,
  useToast,
  ViewToggle,
} from "@/components/ui";
import { api, ApiClientError, type Perm, type RawFileRow, type RawListResponse } from "@/lib/api-client";
import { fileSize } from "@/lib/file-size";
import { folderMaker, planDrop, readPicked, type Dropped } from "@/lib/folder-drop";
import { plural } from "@/lib/hierarchy";
import { locked, offers } from "@/lib/perm";
import { isDismissed, pickDirectory } from "@/lib/pick-directory";
import { pickFiles } from "@/lib/pick-files";
import { disabledCopy, errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { saveFiles } from "@/lib/save-files";
import { useCursorList } from "@/lib/use-cursor-list";
import { isNoteFile, setMediaData, type ScriptMedia } from "@/lib/script-media";
import { useDragMove } from "@/lib/use-drag-move";
import { useFileDrop } from "@/lib/use-file-drop";
import { useLens } from "@/lib/use-view-preference";
import { OwnersDialog, RawFileDialog, RawMoveDialog } from "./raw-dialogs";
import { useScriptBridge } from "./script-bridge";
import { isPreviewComing, kindOfFile, RawFileIcon, RawFilePicture, typeOf } from "./raw-file-look";
import { ASSIGNS, assignEntries, entriesOf, moveEntries, nameOf, useRawChange, useRawPlace, type RawEntry } from "./use-raw";
import { CodecArt } from "@/components/icons/codec-art";
import { CodecIcon } from "@/components/icons/codec-icons";

type Open =
  | { action: "new-folder" }
  | { action: "replace-download"; folderId: string | null; name: string; leftover: { name: string; files: number | null } }
  | { action: "show"; file: RawFileRow }
  | { action: "rename" | "delete"; entry: RawEntry }
  | { action: "move" | "owners"; entries: readonly RawEntry[] };

const filesOf = (page: RawListResponse) => page.files;
/** A preview takes the worker seconds to minutes. */
const LOOK_AGAIN_MS = 10_000;

const insideOf = ({ folders, files }: { folders: number; files: number }) =>
  [folders > 0 ? plural(folders, "folder") : null, files > 0 ? plural(files, "file") : null].filter(Boolean).join(", ") || "Empty";

export interface RawSectionProps {
  projectId: string;
  /** Of the project. */
  perm: Perm;
  /** Here only through a task: they see what is assigned to them, and whose the rest is stays unsaid. */
  limited: boolean;
}

/** Section 2 of a project: its footage and other files, in folders of its own. */
export function RawSection({ projectId, perm, limited }: RawSectionProps) {
  const isOwner = useWorkspaceSession()?.currentWorkspace?._perm?.actions.includes("view_billing") ?? false;
  const { push } = useToast();
  const uploads = useUploadQueue();
  const script = useScriptBridge();
  const folderDownload = useFolderDownload();
  const { folder, owner, raw, setUrl } = useRawPlace(projectId, perm, limited);
  const { lens, isReady, setLens } = useLens("raw", raw, (next) => void setUrl({ raw: next }), "grid");
  const { change, changeNow, refresh } = useRawChange(projectId);
  const [open, setOpen] = React.useState<Open | null>(null);
  const place = `${folder ?? ""} ${owner ?? ""}`;
  const [selection, setSelection] = React.useState<{ place: string; keys: ReadonlySet<string> }>({ place, keys: new Set() });

  const list = useCursorList({
    queryKey: ["raw", projectId, "list", folder, owner],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) =>
      api.listRaw(
        projectId,
        { ...(folder ? { folderId: folder } : {}), ...(owner === "all" ? {} : { owner }), cursor, limit: MAX_PAGE_SIZE / 2 },
        signal,
      ),
    itemsOf: filesOf,
    enabled: owner !== undefined,
    refetchInterval: (files) => (files.some(isPreviewComing) ? LOOK_AGAIN_MS : false),
  });
  const people = useQuery({
    queryKey: ["raw", projectId, "assignees", ""],
    queryFn: ({ signal }) => api.listRawAssignees(projectId, {}, signal),
    // Not `offers`: the server refuses this in a read-only workspace.
    enabled: perm.actions.includes(ASSIGNS),
  });

  // The files one steps through are those of the list, so never one that is not shown to this person.
  const { items: files, hasMore, loadMore } = list;
  const shownAt = open?.action === "show" ? files.findIndex(({ id }) => id === open.file.id) : -1;
  const isLastShown = shownAt >= 0 && shownAt === files.length - 1;
  // Once for each last file: after a failure it is the person who asks again.
  React.useEffect(() => {
    if (isLastShown && hasMore) loadMore();
  }, [isLastShown, hasMore, loadMore]);
  const stepTo = (file: RawFileRow | undefined) => (file ? () => setOpen({ action: "show", file }) : undefined);

  const path = list.first?.path ?? [];
  const entries = entriesOf(list.first?.folders ?? [], list.items);
  // What is selected stays with the place it was selected in, and with what is still there.
  const selected = selection.place === place ? entries.filter(({ key }) => selection.keys.has(key)) : [];
  const select = (key: string, isSelected: boolean) => {
    const keys = new Set(selected.map((entry) => entry.key));
    if (isSelected) keys.add(key);
    else keys.delete(key);
    setSelection({ place, keys });
  };
  const clear = () => setSelection({ place, keys: new Set() });

  // What was pressed is gone with the folder it was in, so the focus goes to where one is now.
  const where = React.useRef<HTMLDivElement>(null);
  const moved = React.useRef(false);
  React.useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    where.current?.focus({ preventScroll: true });
  }, [folder]);
  const go = (folderId: string | null) => {
    moved.current = true;
    void setUrl({ folder: folderId }, { history: "push" });
  };

  /** Folders are made from the top down, then their files follow, three at a time. */
  const add = (dropped: Dropped) => {
    const refusal = !offers(perm, "create_folder")
      ? "You cannot add files to this project."
      : locked(perm, "create_folder")
        ? disabledCopy("create_folder", "read_only")
        : null;
    const plan = refusal ? { refused: refusal } : planDrop(dropped, path.length);
    if ("refused" in plan) return push({ message: plan.refused, tone: "urgent" });
    const ensure = folderMaker(projectId, folder);
    const made = plan.folders.reduce<Promise<unknown>>(
      // One that fails is asked for again by its first file, which then says why.
      (before, folderPath) => before.then(() => ensure(folderPath)).catch(() => undefined),
      Promise.resolve(),
    );
    if (plan.files.length === 0) {
      if (plan.folders.length > 0) {
        void changeNow(
          () => made.then(() => Promise.all(plan.folders.map(ensure))),
          `${plural(plan.folders.length, "folder")} added.`,
        );
      }
      return;
    }
    // They are there now, whether or not a file arrives.
    if (plan.folders.length > 0) void made.then(refresh);
    const here = ["Raw", ...path.map((step) => step.name)];
    uploads?.add(
      plan.files.map(({ path: folderPath, file }) => ({
        file,
        place: [...here, ...folderPath].join(" / "),
        target: async () => {
          await made;
          return {
            intent: "project_file" as const,
            projectId,
            projectFileKind: kindOfFile(file.name),
            rawFolderId: await ensure(folderPath),
          };
        },
      })),
      plan.joined.length > 0 ? [`Folders go eight levels deep, so these became one: ${plan.joined.join(", ")}.`] : [],
    );
  };
  const drop = useFileDrop(add);

  const move = (items: readonly RawEntry[], folderId: string | null) => moveEntries(projectId, items, folderId);
  const asMedia = (file: RawFileRow): ScriptMedia => ({
    type: "file",
    projectId,
    fileId: file.id,
    isPicture: file.mimeType.startsWith("image/"),
    isNote: isNoteFile(file.name, file.sizeBytes),
  });

  const { drag, drop: dropOn } = useDragMove<readonly RawEntry[], string>(
    // A drag may start for a link into the script alone: a folder takes only what may be moved.
    (items, target) => items.every(({ row }) => row._perm.actions.includes("update") && row.id !== target),
    (items, target) => {
      const to = entries.find(({ row }) => row.id === target)?.row.name ?? "the folder";
      void changeNow(() => move(items, target), `Moved ${nameOf(items)} to ${to}.`);
    },
    // A link in the script, which leaves the item where it is.
    (items, transfer) =>
      setMediaData(transfer, items.map((item) => (item.kind === "file" ? asMedia(item.row) : { type: "folder" as const }))),
  );

  const download = async (file: RawFileRow) => {
    try {
      const { url } = await api.getRawFileUrl(projectId, file.id, "download");
      saveFiles([{ url, fileName: file.name }]);
    } catch (error) {
      push({ message: errorCopy(error, "Could not start download."), tone: "urgent" });
    }
  };

  /** Null is everything this person sees here, whatever the filter shows. */
  const downloadFolder = async (folderId: string | null, name: string, isConfirmed = false) => {
    if (!folderDownload) return;
    if (folderDownload.isActive()) {
      return push({ message: "One folder is downloaded at a time. Wait for it, or cancel it.", tone: "urgent" });
    }
    const leftover = folderDownload.leftover();
    if (leftover && !isConfirmed) return setOpen({ action: "replace-download", folderId, name, leftover });
    try {
      const into = await pickDirectory();
      folderDownload.start({ projectId, folderId, name, into });
    } catch (error) {
      if (!isDismissed(error)) push({ message: "That folder cannot be used. Choose another one.", tone: "urgent" });
    }
  };

  const viewOf = (entry: RawEntry) => {
    const { kind, key, row } = entry;
    const { _perm } = row;
    const canMove = _perm.actions.includes("update");
    // Of several that are selected, one drags them all.
    const picking: { selected: boolean; onSelectedChange: (isSelected: boolean) => void } | { selected?: never; onSelectedChange?: never } =
      canMove || _perm.actions.includes("assign_raw")
        ? { selected: selected.some((other) => other.key === key), onSelectedChange: (isSelected: boolean) => select(key, isSelected) }
        : {};
    const dragged = selected.some((other) => other.key === key) && selected.every((other) => other.row._perm.actions.includes("update"));
    return {
      onOpen: () => (kind === "folder" ? go(row.id) : setOpen({ action: "show", file: row })),
      inside: kind === "folder" ? insideOf(row.counts) : fileSize(row.sizeBytes),
      /** The same for a tile, where the name is cut short sooner. */
      detail: kind === "folder" ? insideOf(row.counts) : [typeOf(row.name), fileSize(row.sizeBytes)].filter(Boolean).join(", "),
      owners:
        row.owners.length + row.othersCount > 0 ? (
          <OwnerStack
            key="owners"
            owners={row.owners}
            othersCount={row.othersCount}
            from={row.ownersFrom?.name}
            onPress={_perm.actions.includes("assign_raw") ? () => setOpen({ action: "owners", entries: [entry] }) : undefined}
          />
        ) : null,
      menu: permMenu(_perm, [
        kind === "file" && { label: "Download", needs: "download", onSelect: () => void download(row) },
        kind === "file" && script.canAdd && { label: "Add to script", onSelect: () => script.add([asMedia(row)]) },
        // A folder has no `download` of its own: who sees it may have what they see in it.
        kind === "folder" &&
          row.counts.files > 0 && { label: "Download folder", needs: "view", onSelect: () => void downloadFolder(row.id, row.name) },
        { label: "Rename", needs: "update", onSelect: () => setOpen({ action: "rename", entry }) },
        { label: "Move to…", needs: "update", onSelect: () => setOpen({ action: "move", entries: [entry] }) },
        { label: "Owners…", needs: "assign_raw", onSelect: () => setOpen({ action: "owners", entries: [entry] }) },
        { label: "Delete", needs: "delete", destructive: true, onSelect: () => setOpen({ action: "delete", entry }) },
      ]),
      dragProps: {
        ...(canMove || script.canAdd ? drag(dragged ? selected : [entry]) : {}),
        ...(kind === "folder" ? dropOn(row.id, row.id) : {}),
      },
      picking,
    };
  };

  const all = (action: string) => selected.every(({ row }) => row._perm.actions.includes(action));
  const sectionMenu = permMenu(perm, [
    { label: "New folder…", needs: "create_folder", onSelect: () => setOpen({ action: "new-folder" }) },
    { label: "Upload folder…", needs: "create_folder", onSelect: () => pickFiles({ folder: true }, (files) => add(readPicked(files))) },
  ]);
  const isGone = list.error instanceof ApiClientError && list.error.status === 404 && folder !== null;
  const isFiltered = owner !== "all";
  const canDownload = list.first !== undefined && !isGone && perm.actions.includes("view") && (entries.length > 0 || isFiltered);
  const canSelect = entries.some(({ row }) => row._perm.actions.includes("update") || row._perm.actions.includes("assign_raw"));

  return (
    <Section
      title="Raw videos and assets"
      divided
      {...drop.props}
      isDropTarget={drop.over}
      action={
        offers(perm, "create_folder")
          ? {
              label: "Upload",
              onClick: () => pickFiles({ multiple: true }, (files) => add(readPicked(files))),
              disabledReason: locked(perm, "create_folder") ? readOnlyReason(isOwner) : undefined,
            }
          : undefined
      }
    >
      <FilterBar className="min-h-control-flat">
        {selected.length > 0 ? (
          <>
            <p role="status" className="text-body-sm text-fg-strong">{`${selected.length} selected`}</p>
            {all("assign_raw") ? (
              <Button flat size="sm" variant="ghost" onClick={() => setOpen({ action: "owners", entries: selected })}>
                Owners…
              </Button>
            ) : null}
            {all("update") ? (
              <Button flat size="sm" variant="ghost" onClick={() => setOpen({ action: "move", entries: selected })}>
                Move to…
              </Button>
            ) : null}
            <Button flat size="sm" variant="ghost" onClick={clear}>
              Clear
            </Button>
          </>
        ) : limited ? null : (
          <InlineSelect
            field
            label="Owner"
            value={owner ?? "all"}
            onChange={(next) => void setUrl({ owner: next })}
            options={[
              { value: "all", label: "All owners" },
              { value: "me", label: "Assigned to me" },
              { value: "none", label: "Nobody assigned" },
              ...(people.data?.assignees.map((person) => ({ value: person.memberId, label: person.name })) ?? []),
            ]}
            placeholder="One person"
          />
        )}
        <div className="ml-auto flex items-center gap-2">
          {canDownload ? (
            <Button flat size="sm" onClick={() => void downloadFolder(folder, path.at(-1)?.name ?? "Raw")}>
              {folder === null ? "Download all" : "Download folder"}
            </Button>
          ) : null}
          <ViewToggle value={lens} onChange={setLens} />
          {sectionMenu ? <ActionMenu title="Raw">{sectionMenu}</ActionMenu> : null}
        </div>
      </FilterBar>
      {folder !== null && !isGone ? (
        <div ref={where} tabIndex={-1}>
          <Breadcrumbs
            label="Raw folder"
            items={[
              { label: "Raw", onSelect: () => go(null) },
              ...path.map((step) => ({ label: step.name, onSelect: () => go(step.id) })),
            ]}
          />
        </div>
      ) : null}
      {isGone ? (
        <EmptyState
          flat
          icon={<CodecArt name="empty-folder" />}
          message="This folder is no longer available."
          action={
            <Button flat onClick={() => go(null)}>
              Back to all raw files
            </Button>
          }
        />
      ) : list.error && !list.first ? (
        <ErrorState flat message={errorCopy(list.error, "Could not load the raw files.")} onRetry={() => void list.reload()} />
      ) : list.loading || !isReady ? (
        <SkeletonRows />
      ) : entries.length === 0 ? (
        <EmptyState
          flat
          icon={<CodecArt name="folder-empty" />}
          message={
            isFiltered
              ? "Nothing here has that owner."
              : offers(perm, "create_folder")
                ? "Nothing here yet. Drop files or folders here."
                : "Nothing here yet."
          }
        />
      ) : lens === "grid" ? (
        // Folders first, drawn, in narrower columns; then the files as pictures.
        <div className="flex flex-col gap-4">
          {entries.some((entry) => entry.kind === "folder") ? (
            <MediaGrid aria-label="Raw folders" compact selectable={canSelect} selecting={selected.length > 0}>
              {entries
                .flatMap((entry) => (entry.kind === "folder" ? [entry] : []))
                .map((entry) => {
                  const { onOpen, detail, owners, menu, dragProps, picking } = viewOf(entry);
                  const full = entry.row.counts.files + entry.row.counts.folders > 0;
                  return (
                    <MediaItem
                      key={entry.key}
                      tonal
                      title={entry.row.name}
                      onOpen={onOpen}
                      picture={<MediaGlyph shape={full ? "folder" : "empty-folder"} />}
                      lines={[detail]}
                      menu={menu}
                      meta={owners ? [owners] : []}
                      dragProps={dragProps}
                      {...picking}
                    />
                  );
                })}
            </MediaGrid>
          ) : null}
          {entries.some((entry) => entry.kind === "file") ? (
            <MediaGrid aria-label="Raw files" selectable={canSelect} selecting={selected.length > 0}>
              {entries
                .filter((entry) => entry.kind === "file")
                .map((entry) => {
                  const { onOpen, detail, owners, menu, dragProps, picking } = viewOf(entry);
                  return (
                    <MediaItem
                      key={entry.key}
                      title={entry.row.name}
                      onOpen={onOpen}
                      picture={<RawFilePicture file={entry.row} />}
                      lines={[detail]}
                      menu={menu}
                      meta={owners ? [owners] : []}
                      dragProps={dragProps}
                      {...picking}
                    />
                  );
                })}
            </MediaGrid>
          ) : null}
        </div>
      ) : (
        <RowList aria-label="Raw files">
          {entries.map((entry) => {
            const { onOpen, inside, owners, menu, dragProps, picking } = viewOf(entry);
            return (
              <Row
                key={entry.key}
                title={entry.row.name}
                onSelect={onOpen}
                leading={entry.kind === "folder" ? <CodecIcon name={entry.row.counts.files + entry.row.counts.folders > 0 ? "folder-full" : "folder"} /> : <RawFileIcon name={entry.row.name} />}
                meta={inside}
                trailing={
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="flex w-20 justify-end max-sm:w-auto">{owners}</span>
                    {menu ? <ActionMenu title={entry.row.name}>{menu}</ActionMenu> : null}
                  </span>
                }
                dragProps={dragProps}
                {...picking}
              />
            );
          })}
        </RowList>
      )}
      {!list.loading && list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
      {open?.action === "new-folder" ? (
        <NameDialog
          title="New folder"
          label="Name"
          submitLabel="Create folder"
          maxLength={120}
          onClose={() => setOpen(null)}
          onSubmit={(name) =>
            change(() => api.createRawFolder(projectId, { parentId: folder, name }, crypto.randomUUID()), "Folder created.")
          }
        />
      ) : open?.action === "replace-download" ? (
        <FormDialog
          title={`Replace the download of ${open.leftover.name}?`}
          description={
            open.leftover.files === null
              ? "It has not been downloaded yet."
              : `${plural(open.leftover.files, "file")} of it ${open.leftover.files === 1 ? "has" : "have"} not been downloaded. What has arrived stays on your disk.`
          }
          submitLabel="Replace"
          onClose={() => setOpen(null)}
          // In the click itself, or the browser opens no picker.
          onSubmit={() => downloadFolder(open.folderId, open.name, true)}
        />
      ) : open?.action === "show" ? (
        <RawFileDialog
          projectId={projectId}
          file={files[shownAt] ?? open.file}
          steps={
            shownAt >= 0 && (files.length > 1 || hasMore)
              ? {
                  position: `${shownAt + 1} of ${files.length}${hasMore ? "+" : ""}`,
                  onPrevious: stepTo(files[shownAt - 1]),
                  onNext: stepTo(files[shownAt + 1]) ?? (hasMore ? loadMore : undefined),
                  isLoadingNext: isLastShown && list.loadingMore,
                }
              : undefined
          }
          onDownload={() => void download(open.file)}
          onClose={() => setOpen(null)}
        />
      ) : open?.action === "rename" ? (
        <NameDialog
          title={`Rename ${open.entry.kind}`}
          label="Name"
          initial={open.entry.row.name}
          submitLabel="Rename"
          maxLength={open.entry.kind === "folder" ? 120 : 200}
          onClose={() => setOpen(null)}
          onSubmit={(name) => {
            const { kind, row } = open.entry;
            return change(() => api.renameRaw(projectId, { kind, id: row.id }, { name, expectedRowVersion: row.rowVersion }), "Renamed.");
          }}
        />
      ) : open?.action === "delete" ? (
        <FormDialog
          title={`Delete ${open.entry.row.name}?`}
          description={
            open.entry.kind === "folder"
              ? `What is in it is deleted too: ${insideOf(open.entry.row.counts).toLowerCase()}.`
              : "The file is deleted for everyone in this project."
          }
          submitLabel="Delete"
          destructive
          onClose={() => setOpen(null)}
          onSubmit={() => {
            const { kind, row } = open.entry;
            return change(() => api.deleteRaw(projectId, { kind, id: row.id }, row.rowVersion), "Deleted.");
          }}
        />
      ) : open?.action === "move" ? (
        <RawMoveDialog
          projectId={projectId}
          entries={open.entries}
          path={path}
          onClose={() => setOpen(null)}
          onMove={async (folderId) => {
            await change(() => move(open.entries, folderId), `Moved ${nameOf(open.entries)}.`);
            clear();
          }}
        />
      ) : open?.action === "owners" ? (
        <OwnersDialog
          projectId={projectId}
          entries={open.entries}
          onClose={() => setOpen(null)}
          onSave={(added, removed) => change(() => assignEntries(projectId, open.entries, added, removed), "Owners changed.")}
        />
      ) : null}
    </Section>
  );
}
