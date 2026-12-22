"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { FolderIcon, LinkIcon, VideoIcon } from "lucide-react";
import type { ShareLinkMode, ShareLinkScope } from "@repo/shared";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  EmptyState,
  ErrorState,
  Field,
  FormDialog,
  Input,
  LoadMore,
  Select,
  SkeletonRows,
  useToast,
} from "@/components/ui";
import { api, type ShareLinkRow } from "@/lib/api-client";
import { endOfDay } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy } from "@/lib/reason-copy";
import { fetchAll, PICKER_CAP, useCursorList } from "@/lib/use-cursor-list";

const linksOf = (page: { shareLinks: ShareLinkRow[] }) => page.shareLinks;
const ALL_CUTS = "All client-visible cuts";

/** Every video of the project for the picker, up to its cap, and its groups. */
async function pickable(projectId: string) {
  const [videos, { folders }] = await Promise.all([
    fetchAll((page) => api.listProjectVideos(projectId, undefined, page), (page) => page.assets),
    api.listProjectFolders(projectId),
  ]);
  return { videos: videos.items, cut: videos.truncated, groups: folders.map((folder) => folder.name) };
}

export interface ProjectSharesPanelProps {
  projectId: string;
  /** Opens the form for this group of videos at once. */
  forGroup?: string;
}

/** The links that show videos of a project to people without an account. */
export function ProjectSharesPanel({ projectId, forGroup }: ProjectSharesPanelProps) {
  const { push } = useToast();
  const [creating, setCreating] = React.useState(forGroup !== undefined);
  const [url, setUrl] = React.useState<string | null>(null);
  const list = useCursorList({
    queryKey: ["share-links", projectId],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listShareLinks(projectId, undefined, { cursor }, signal),
    itemsOf: linksOf,
  });
  const choices = useQuery({ queryKey: ["share-choices", projectId], queryFn: () => pickable(projectId) });
  const { items: links, reload } = list;
  const canCreate = Boolean(list.first?._perm?.actions.includes("share_link_create"));

  const readAgain = () =>
    reload().catch((error: unknown) =>
      push({ message: errorCopy(error, "Could not load share links."), tone: "urgent" }),
    );

  const revoke = async (link: ShareLinkRow) => {
    try {
      await api.revokeShareLink(link.id, link.rowVersion);
      push({ message: "Share link revoked.", tone: "success" });
    } catch (error) {
      push({ message: errorCopy(error, "Could not revoke share link."), tone: "urgent" });
    }
    await readAgain();
  };

  if (list.error && !list.first) {
    return <ErrorState flat message={errorCopy(list.error, "Could not load share links.")} onRetry={() => void reload()} />;
  }
  if (list.loading) return <SkeletonRows />;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-body-sm text-fg-secondary">A link shows a video, or a group of them, to someone without an account.</p>
      {canCreate ? (
        <div>
          <Button flat size="sm" onClick={() => setCreating(true)}>
            New share link
          </Button>
        </div>
      ) : null}
      {links.length === 0 ? (
        <EmptyState flat icon={<LinkIcon strokeWidth={ICON_STROKE} />} message="No share links yet." />
      ) : (
        <ul aria-label="Share links" className="divide-y divide-subtle">
          {links.map((link) => {
            const isRevoked = Boolean(link.revokedAt);
            const Icon = link.scope === "folder" ? FolderIcon : VideoIcon;
            const title =
              link.scope === "folder"
                ? `Folder: ${link.folderName ?? ALL_CUTS}`
                : (choices.data?.videos.find((video) => video.id === link.assetId)?.title ?? "Video cut");
            return (
              <li key={link.id} className="flex items-center gap-3 py-2">
                <Icon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4 shrink-0 text-fg-secondary" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body-sm text-fg-primary">{title}</p>
                  <p className="flex flex-wrap gap-x-3 text-caption text-fg-muted">
                    <span>{link.mode === "presentation" ? "Presentation" : "Review"}</span>
                    {link.canComment ? <span>Comments</span> : null}
                    {link.canApprove ? <span>Approvals</span> : null}
                    {link.canDownload ? <span>Download</span> : null}
                    {link.hasPasscode ? <span>Passcode</span> : null}
                    {isRevoked ? <span className="text-status-urgent-fg">Revoked</span> : null}
                  </p>
                </div>
                {link._perm.actions.includes("share_link_revoke") && !isRevoked ? (
                  <Button flat size="sm" variant="ghost" aria-label={`Revoke ${title}`} onClick={() => void revoke(link)}>
                    Revoke
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
      {creating && canCreate ? (
        <NewShareLinkDialog
          projectId={projectId}
          forGroup={forGroup}
          choices={choices.data}
          onClose={() => setCreating(false)}
          onCreated={(token) => {
            setUrl(`${window.location.origin}/share/${token}`);
            void readAgain();
          }}
        />
      ) : null}
      {url ? <ShareUrlDialog url={url} onClose={() => setUrl(null)} /> : null}
    </div>
  );
}

/** The link is shown this once: the server keeps only its hash. */
function ShareUrlDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const { push } = useToast();
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        flat
        title="Share link created"
        description="Copy it now. It is not shown again."
        footer={
          <>
            <Button flat variant="ghost" onClick={onClose}>
              Done
            </Button>
            <Button
              flat
              variant="primary"
              onClick={() =>
                navigator.clipboard.writeText(url).then(
                  () => push({ message: "Copied share link.", tone: "success" }),
                  () => push({ message: "Could not copy. Select the link and copy it.", tone: "urgent" }),
                )
              }
            >
              Copy
            </Button>
          </>
        }
      >
        <Input flat readOnly aria-label="Share link" value={url} onFocus={(event) => event.target.select()} />
      </DialogContent>
    </Dialog>
  );
}

const PERMISSIONS = [
  { key: "canComment", label: "Allow comments", reviewOnly: true },
  { key: "canApprove", label: "Allow approvals", reviewOnly: true },
  { key: "canDownload", label: "Allow downloads", reviewOnly: false },
] as const;

function NewShareLinkDialog({
  projectId,
  forGroup,
  choices,
  onClose,
  onCreated,
}: {
  projectId: string;
  forGroup: string | undefined;
  choices: Awaited<ReturnType<typeof pickable>> | undefined;
  onClose: () => void;
  onCreated: (token: string) => void;
}) {
  const [scope, setScope] = React.useState<ShareLinkScope>(forGroup === undefined ? "video" : "folder");
  const [mode, setMode] = React.useState<ShareLinkMode>("review");
  const [chosenVideo, setVideo] = React.useState<string | null>(null);
  const [group, setGroup] = React.useState(forGroup ?? "");
  // Approvals are off unless asked for: a guest cannot decide before B6, so the box would promise too much.
  const [allowed, setAllowed] = React.useState({ canComment: true, canApprove: false, canDownload: false });
  const [passcode, setPasscode] = React.useState("");
  const [expires, setExpires] = React.useState("");
  const video = chosenVideo ?? choices?.videos[0]?.id;
  const isReview = mode === "review";

  return (
    <FormDialog
      title="New share link"
      submitLabel="Create link"
      ready={scope === "folder" || video !== undefined}
      failure="Could not create share link."
      onClose={onClose}
      onSubmit={async () => {
        const { token } = await api.createShareLink({
          scope,
          mode,
          projectId,
          ...(scope === "video" ? { assetId: video } : group ? { folderName: group } : {}),
          canComment: isReview && allowed.canComment,
          canApprove: isReview && allowed.canApprove,
          canDownload: allowed.canDownload,
          ...(passcode.trim() ? { passcode: passcode.trim() } : {}),
          ...(expires ? { expiresAt: endOfDay(expires) } : {}),
        });
        onCreated(token);
      }}
    >
      <div className="grid grid-cols-2 gap-4">
        <Field label="Shows">
          {(id) => (
            <Select id={id} value={scope} onChange={(event) => setScope(event.target.value as ShareLinkScope)}>
              <option value="video">One video</option>
              <option value="folder">A group of videos</option>
            </Select>
          )}
        </Field>
        <Field label="Mode">
          {(id) => (
            <Select id={id} value={mode} onChange={(event) => setMode(event.target.value as ShareLinkMode)}>
              <option value="review">Review</option>
              <option value="presentation">Presentation</option>
            </Select>
          )}
        </Field>
      </div>
      {scope === "video" ? (
        <Field label="Video">
          {(id) => (
            <Select id={id} value={video ?? ""} onChange={(event) => setVideo(event.target.value)}>
              {choices?.videos.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : (
        <Field label="Group">
          {(id) => (
            <Select id={id} value={group} onChange={(event) => setGroup(event.target.value)}>
              <option value="">{ALL_CUTS}</option>
              {[...new Set([...(forGroup ? [forGroup] : []), ...(choices?.groups ?? [])])].map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {scope === "video" && choices?.cut ? (
        <p className="text-caption text-fg-muted">{`Only the first ${PICKER_CAP} videos are listed.`}</p>
      ) : null}
      <div className="flex flex-col">
        {PERMISSIONS.filter(({ reviewOnly }) => isReview || !reviewOnly).map(({ key, label }) => (
          <label
            key={key}
            className="flex min-h-control-flat items-center gap-2 text-body-sm text-fg-primary pointer-coarse:min-h-11"
          >
            <Checkbox
              checked={allowed[key]}
              onCheckedChange={(checked) => setAllowed((current) => ({ ...current, [key]: checked === true }))}
            />
            {label}
          </label>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Passcode (optional)">
          {(id) => (
            <Input
              flat
              id={id}
              type="password"
              autoComplete="new-password"
              value={passcode}
              onChange={(event) => setPasscode(event.target.value)}
            />
          )}
        </Field>
        <Field label="Expires (optional)">
          {(id) => <Input flat id={id} type="date" value={expires} onChange={(event) => setExpires(event.target.value)} />}
        </Field>
      </div>
    </FormDialog>
  );
}
