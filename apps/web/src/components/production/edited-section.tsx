"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { BriefcaseIcon, ClapperboardIcon, UserIcon } from "lucide-react";
import { MAX_PAGE_SIZE, PURGE_AFTER_DAYS } from "@repo/shared";
import { NameDialog } from "@/components/hierarchy/name-dialog";
import { useWorkspaceSession } from "@/components/providers";
import { useUploadQueue } from "@/components/uploads/uploads-provider";
import {
  ActionMenu,
  EmptyState,
  ErrorState,
  Field,
  FilterBar,
  FormDialog,
  InlineLabel,
  InlineSelect,
  LoadMore,
  MediaGlyph,
  MediaGrid,
  MediaItem,
  permMenu,
  Row,
  RowList,
  Section,
  Select,
  SkeletonRows,
  StatusLabel,
  ThumbnailFrame,
  useToast,
  ViewToggle,
} from "@/components/ui";
import { api, type EditedVideo, type Perm } from "@/lib/api-client";
import { dueText, taskHref } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { disabledCopy, errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { planDrop, readPicked, type Dropped } from "@/lib/folder-drop";
import { locked, offers } from "@/lib/perm";
import { pickFiles } from "@/lib/pick-files";
import { saveFiles } from "@/lib/save-files";
import { setMediaData, type ScriptMedia } from "@/lib/script-media";
import { useCursorList } from "@/lib/use-cursor-list";
import { useFileDrop } from "@/lib/use-file-drop";
import { useLens } from "@/lib/use-view-preference";
import type { ProjectPanel } from "./project-page";
import { useScriptBridge } from "./script-bridge";
import { useEditedUrl, useVideoChange, useVideoGroups, useVideoStatus, VIDEO_STATUS, VIDEO_STATUSES } from "./use-edited";
import { VersionsDialog } from "./versions-dialog";

type Video = EditedVideo & { id: string };
type Open = { action: "rename" | "group" | "versions" | "archive" | "delete"; video: Video } | { action: "new-group" };

const videosOf = (page: { items: EditedVideo[] }): Video[] => page.items.map((item) => ({ ...item, id: item.deliverableId }));

export interface EditedSectionProps {
  projectId: string;
  /** Of the project. */
  perm: Perm;
  canShare: boolean;
  onOpenPanel: (panel: ProjectPanel) => void;
}

/** Section 1 of a project: its videos, planned and cut. */
export function EditedSection({ projectId, perm, canShare, onOpenPanel }: EditedSectionProps) {
  const isOwner = useWorkspaceSession()?.currentWorkspace?._perm?.actions.includes("view_billing") ?? false;
  const router = useRouter();
  const script = useScriptBridge();
  const { push } = useToast();
  const [url, setUrl] = useEditedUrl();
  const { status, group, editor } = url;
  const { lens, isReady, setLens } = useLens("edited", url.edited, (edited) => void setUrl({ edited }), "grid");
  const [open, setOpen] = React.useState<Open | null>(null);
  const groups = useVideoGroups(projectId);
  const { change, changeNow } = useVideoChange(projectId);
  const filter = {
    ...(status ? { status } : {}),
    ...(group ? { group } : {}),
    ...(editor ? { assigneeId: editor } : {}),
  };
  const list = useCursorList({
    queryKey: ["edited", projectId, "list", filter],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) =>
      api.listEdited(projectId, { ...filter, cursor, limit: MAX_PAGE_SIZE / 2 }, signal),
    itemsOf: videosOf,
    isReadOnReturn: true,
  });
  const statuses = useVideoStatus(projectId, list.items.some(({ taskId }) => taskId !== null));
  const close = () => setOpen(null);

  const uploads = useUploadQueue();
  /** Each file is a video of its own, in the group that is chosen. */
  const upload = (dropped: Dropped) => {
    const refusal = !offers(perm, "upload")
      ? "You cannot upload videos to this project."
      : locked(perm, "upload")
        ? disabledCopy("upload", "read_only")
        : null;
    // The folders say nothing here, but the limits of one drop are the same.
    const plan = refusal ? { refused: refusal } : planDrop({ folders: [], files: dropped.files.map(({ file }) => ({ path: [], file })) }, 0);
    if ("refused" in plan) return push({ message: plan.refused, tone: "urgent" });
    uploads?.add(
      plan.files.map(({ file }) => ({
        file,
        place: group ? `Edited, ${group}` : "Edited",
        target: () => ({
          intent: "new_deliverable",
          projectId,
          newDeliverableName: file.name.replace(/\.[^.]+$/, "").slice(0, 200) || file.name,
          folderName: group,
        }),
      })),
    );
  };
  const uploadVersion = (video: Video) =>
    pickFiles({ accept: "video/*" }, ([file]) =>
      uploads?.add([
        { file: file!, place: video.name, target: () => ({ intent: "new_version", projectId, targetDeliverableId: video.id }) },
      ]),
    );
  const drop = useFileDrop(upload);

  const project = encodeURIComponent(projectId);
  const taskOf = ({ taskId }: Video) => (taskId ? taskHref(projectId, taskId) : `/tasks?project=${project}`);
  const hrefOf = (video: Video) =>
    video.versionId ? `/projects/${project}/videos/${encodeURIComponent(video.versionId)}` : taskOf(video);

  const downloadAll = async () => {
    try {
      const { files } = await api.getFolderDownloadUrls(projectId, group ? { folderName: group } : undefined);
      saveFiles(files.map(({ downloadUrl, fileName }) => ({ url: downloadUrl, fileName })));
      push({
        message: files.length === 0 ? "There is nothing to download here." : `Starting ${files.length === 1 ? "1 download" : `${files.length} downloads`}.`,
        tone: files.length === 0 ? "attention" : "success",
      });
    } catch (error) {
      push({ message: errorCopy(error, "Could not start download."), tone: "urgent" });
    }
  };

  const groupId = group ? groups.idOf(group) : undefined;
  const sectionMenu = permMenu(perm, [
    { label: "New group…", needs: "create_folder", onSelect: () => setOpen({ action: "new-group" }) },
    groups.canDownload && { label: group ? `Download ${group}` : "Download all", onSelect: () => void downloadAll() },
    canShare &&
      group !== null && { label: `Share ${group}…`, needs: "share_link_create", onSelect: () => onOpenPanel({ name: "shares", group }) },
    group !== null &&
      groupId !== undefined && {
        label: `Remove group ${group}`,
        needs: "delete_folder",
        destructive: true,
        onSelect: () =>
          void changeNow(
            async () => {
              await api.deleteProjectFolder(projectId, groupId);
              await setUrl({ group: null });
            },
            "Group removed.",
            "Could not remove the group.",
          ),
      },
    groups.archived > 0 && { label: "Archived videos", onSelect: () => onOpenPanel({ name: "archived" }) },
  ]);

  const asMedia = (video: Video): ScriptMedia => ({
    type: "video",
    projectId,
    deliverableId: video.id,
    versionId: video.versionId!,
  });
  /** To the script below, and nowhere else: a video of Edited is not moved by a drag. */
  const dragOf = (video: Video) =>
    script.canAdd && video.versionId !== null
      ? { draggable: true, onDragStart: (event: React.DragEvent) => setMediaData(event.dataTransfer, [asMedia(video)]) }
      : undefined;

  const menuOf = (video: Video) =>
    permMenu(video._perm, [
      video.taskId !== null && video.versionId !== null && { label: "Open task", onSelect: () => router.push(taskOf(video)) },
      video.versionId !== null && { label: "Versions…", onSelect: () => setOpen({ action: "versions", video }) },
      video.versionId !== null && script.canAdd && { label: "Add to script", onSelect: () => script.add([asMedia(video)]) },
      {
        label: video.versionId === null ? "Upload first version…" : "Upload new version…",
        needs: "upload",
        onSelect: () => uploadVersion(video),
      },
      { label: "Rename", needs: "update", onSelect: () => setOpen({ action: "rename", video }) },
      { label: "Change group…", needs: "update", onSelect: () => setOpen({ action: "group", video }) },
      { label: "Archive", needs: "archive", onSelect: () => setOpen({ action: "archive", video }) },
      { label: "Delete", needs: "delete_deliverable", destructive: true, onSelect: () => setOpen({ action: "delete", video }) },
    ]);

  const pictureOf = (video: Video) =>
    video.versionId === null ? (
      <MediaGlyph shape="planned" label="Planned" />
    ) : (
      <ThumbnailFrame flat src={video.posterUrl} timecodeMs={video.durationMs ?? undefined} version={video.versionNumber ?? undefined} />
    );
  const statusOf = (video: Video) => {
    const task = statuses.taskOf(video);
    const options = task ? statuses.optionsFor(task) : [];
    // What its versions say comes before its task: "Ready to send" has no status of a task to choose.
    if (video.status.source === "review" || !task || !offers(task._perm, "update") || options.length === 0) {
      return <StatusLabel key="status" status={VIDEO_STATUS[video.status.key].status} label={video.status.label} />;
    }
    return (
      <InlineSelect
        key="status"
        label={`Status of ${video.name}`}
        value={statuses.valueOf(task)}
        options={options}
        onChange={(statusId) => void statuses.change(task, statusId)}
        disabledReason={locked(task._perm, "update") ? readOnlyReason(isOwner) : undefined}
      />
    );
  };
  const editorOf = (video: Video) =>
    video.editor ? (
      <InlineLabel key="editor" label="Editor" text={video.editor.name} person />
    ) : (
      <InlineLabel key="editor" label="Editor" text="No editor" icon={<UserIcon strokeWidth={ICON_STROKE} />} />
    );
  const clientOf = (video: Video) =>
    video.client ? (
      <InlineLabel key="client" label="Client" text={video.client.name} icon={<BriefcaseIcon strokeWidth={ICON_STROKE} />} />
    ) : null;
  const dueOf = (video: Video) => dueText(video.dueAt);

  const isFiltered = Object.keys(filter).length > 0;
  return (
    <Section
      title="Edited"
      divided
      {...drop.props}
      isDropTarget={drop.over}
      action={
        offers(perm, "upload")
          ? {
              label: "Upload",
              onClick: () => pickFiles({ accept: "video/*", multiple: true }, (files) => upload(readPicked(files))),
              disabledReason: locked(perm, "upload") ? readOnlyReason(isOwner) : undefined,
            }
          : undefined
      }
    >
      <FilterBar>
        <InlineSelect
          field
          label="Status"
          value={status ?? "all"}
          onChange={(next) => void setUrl({ status: next === "all" ? null : next })}
          options={[
            { value: "all" as const, label: "All statuses" },
            ...VIDEO_STATUSES.map((value) => ({ value, ...VIDEO_STATUS[value] })),
          ]}
        />
        {groups.names.length > 0 || group ? (
          <InlineSelect
            field
            label="Group"
            value={group ?? ""}
            onChange={(next) => void setUrl({ group: next || null })}
            options={[
              { value: "", label: "All groups" },
              ...[...new Set([...groups.names, ...(group ? [group] : [])])].map((name) => ({ value: name, label: name })),
            ]}
          />
        ) : null}
        <InlineSelect
          field
          label="Editor"
          value={editor ?? "all"}
          onChange={(next) => void setUrl({ editor: next === "all" ? null : next })}
          options={[
            { value: "all", label: "All editors" },
            { value: "me", label: "Assigned to me" },
            { value: "none", label: "Nobody assigned" },
          ]}
        />
        <div className="ml-auto flex items-center gap-1">
          <ViewToggle value={lens} onChange={setLens} />
          {sectionMenu ? <ActionMenu title="Edited">{sectionMenu}</ActionMenu> : null}
        </div>
      </FilterBar>
      {list.error && !list.first ? (
        <ErrorState flat message={errorCopy(list.error, "Could not load videos.")} onRetry={() => void list.reload()} />
      ) : list.loading || !isReady ? (
        <SkeletonRows />
      ) : list.items.length === 0 ? (
        <EmptyState
          flat
          icon={<ClapperboardIcon strokeWidth={ICON_STROKE} />}
          message={isFiltered ? "No videos match." : "No videos yet."}
        />
      ) : lens === "grid" ? (
        <MediaGrid aria-label="Edited videos">
          {list.items.map((video) => (
            <MediaItem
              key={video.id}
              title={video.name}
              href={hrefOf(video)}
              lines={[video.description, dueOf(video)].filter(Boolean)}
              picture={pictureOf(video)}
              menu={menuOf(video)}
              dragProps={dragOf(video)}
              meta={[statusOf(video), editorOf(video), clientOf(video)].filter(Boolean)}
            />
          ))}
        </MediaGrid>
      ) : (
        <RowList aria-label="Edited videos">
          {list.items.map((video) => {
            const menu = menuOf(video);
            return (
              <Row
                key={video.id}
                dragProps={dragOf(video)}
                title={video.name}
                href={hrefOf(video)}
                leading={<ClapperboardIcon strokeWidth={ICON_STROKE} />}
                meta={
                  <span className="flex items-center gap-4">
                    <span className="w-24 truncate max-xl:hidden">{dueOf(video)}</span>
                    <span className="flex w-36 max-md:hidden">{editorOf(video)}</span>
                    <span className="w-20 text-right max-md:hidden">
                      {video.versionNumber === null ? "Planned" : `Version ${video.versionNumber}`}
                    </span>
                  </span>
                }
                control={<div className="flex md:w-40">{statusOf(video)}</div>}
                trailing={menu ? <ActionMenu title={video.name}>{menu}</ActionMenu> : undefined}
              />
            );
          })}
        </RowList>
      )}
      {!list.loading && list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
      {open?.action === "new-group" ? (
        <NameDialog
          title="New group"
          label="Group name"
          submitLabel="Create group"
          maxLength={120}
          onClose={close}
          onSubmit={(name) => change(() => api.createProjectFolder(projectId, name), "Group created.")}
        />
      ) : open?.action === "rename" ? (
        <NameDialog
          title="Rename video"
          label="Name"
          initial={open.video.name}
          submitLabel="Rename"
          maxLength={200}
          onClose={close}
          onSubmit={(title) => change(() => api.updateVideoAsset(open.video.id, { title }), "Renamed.")}
        />
      ) : open?.action === "group" ? (
        <GroupDialog
          video={open.video}
          groups={groups.names}
          onClose={close}
          onSubmit={(folderName) =>
            change(() => api.updateVideoAsset(open.video.id, { folderName }), folderName ? `Moved to ${folderName}.` : "Moved out of its group.")
          }
        />
      ) : open?.action === "versions" ? (
        <VersionsDialog
          projectId={projectId}
          video={{ name: open.video.name, versionId: open.video.versionId! }}
          onClose={close}
        />
      ) : open?.action === "archive" ? (
        <FormDialog
          title={`Archive ${open.video.name}?`}
          description="It leaves this list. You can bring it back from Archived videos."
          submitLabel="Archive"
          onClose={close}
          onSubmit={() => change(() => api.archiveVideoAsset(open.video.id, open.video._perm.rowVersion!), "Video archived.")}
        />
      ) : open?.action === "delete" ? (
        <FormDialog
          title={`Delete ${open.video.name}?`}
          description={`All its versions and comments are deleted with it. You can restore it from Recently deleted for ${PURGE_AFTER_DAYS} days.`}
          submitLabel="Delete"
          destructive
          onClose={close}
          onSubmit={() => change(() => api.deleteVideoAsset(open.video.id), "Video deleted.")}
        />
      ) : null}
    </Section>
  );
}

function GroupDialog({
  video,
  groups,
  onSubmit,
  onClose,
}: {
  video: Video;
  groups: readonly string[];
  onSubmit: (group: string | null) => Promise<unknown>;
  onClose: () => void;
}) {
  const [group, setGroup] = React.useState(video.group ?? "");
  return (
    <FormDialog
      title={`Group of ${video.name}`}
      submitLabel="Save"
      ready={group !== (video.group ?? "")}
      onClose={onClose}
      onSubmit={() => onSubmit(group || null)}
    >
      <Field label="Group">
        {(id) => (
          <Select id={id} value={group} onChange={(event) => setGroup(event.target.value)}>
            <option value="">No group</option>
            {[...new Set([...groups, ...(video.group ? [video.group] : [])])].map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </FormDialog>
  );
}
