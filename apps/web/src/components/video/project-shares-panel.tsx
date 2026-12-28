"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { FolderIcon, LinkIcon, VideoIcon } from "lucide-react";
import { SHARE_LINK_LABEL_LENGTH, type UpdateShareLinkInput } from "@repo/shared";
import { useWorkspaceSession } from "@/components/providers";
import { LinkDialog, useCopyLink } from "@/components/share/link-dialog";
import { CheckField, linkProblems, LinkSettings, type LinkSettingsValue } from "@/components/share/link-settings";
import { ShareDialog } from "@/components/share/share-dialog";
import {
  ActionMenu,
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  ErrorState,
  Field,
  FormDialog,
  Input,
  LoadMore,
  permMenu,
  SkeletonRows,
  StatusLabel,
  useToast,
  type StatusName,
} from "@/components/ui";
import { api, type Perm, type ShareLinkRow } from "@/lib/api-client";
import { endOfDay, plural } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { CopyError, errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { locked, offers } from "@/lib/perm";
import { since } from "@/lib/since";
import { useCursorList } from "@/lib/use-cursor-list";
import { useFieldErrors } from "@/lib/use-field-errors";
import { useViewPreference } from "@/lib/use-view-preference";

const linksOf = (page: { shareLinks: ShareLinkRow[] }) => page.shareLinks;

const STATUS: Record<ShareLinkRow["status"], { label: string; tone: StatusName }> = {
  active: { label: "Active", tone: "success" },
  expired: { label: "Ended", tone: "neutral" },
  revoked: { label: "Revoked", tone: "urgent" },
};

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** What it shows, by the name of the thing. */
const targetOf = ({ target }: ShareLinkRow) => {
  if (target.type === "project") return "Everything the client can see";
  if (target.type === "canvas") return target.name ? `Canvas of ${target.name}` : "A canvas";
  if (target.type === "script") return target.name ? `Script: ${target.name}` : "A script";
  if (target.type === "storyboard") return target.name ? `Storyboard: ${target.name}` : "A storyboard";
  return target.name ?? (target.type === "folder" ? "A group" : "A video");
};
const nameOf = (link: ShareLinkRow) => link.label ?? targetOf(link);

const factsOf = (link: ShareLinkRow) =>
  [
    link.label ? targetOf(link) : null,
    link.mode === "presentation" ? "To watch only" : null,
    link.canComment ? "Comments" : null,
    link.canApprove ? "Approvals" : null,
    link.canDownload ? "Downloads" : null,
    link.hasPasscode ? "Passcode" : null,
  ].filter(Boolean);
const historyOf = (link: ShareLinkRow) =>
  [
    link.lastOpenedAt ? `Opened ${since(link.lastOpenedAt)} ago` : "Never opened",
    link.expiresAt ? `${link.status === "expired" ? "Ended" : "Ends"} ${day(link.expiresAt)}` : null,
    link.createdBy ? `By ${link.createdBy}` : null,
  ].filter(Boolean);

type Open =
  | { what: "new" }
  | { what: "edit" | "guests" | "revoke"; link: ShareLinkRow }
  | { what: "url"; link: ShareLinkRow; url: string };

export interface ProjectSharesPanelProps {
  projectId: string;
  /** Opens the form for this group of videos at once. */
  forGroup?: string;
}

/** The links that show videos of a project to people without an account. */
export function ProjectSharesPanel({ projectId, forGroup }: ProjectSharesPanelProps) {
  const isOwner = useWorkspaceSession()?.currentWorkspace?._perm?.actions.includes("view_billing") ?? false;
  const { push } = useToast();
  const copy = useCopyLink();
  const [open, setOpen] = React.useState<Open | null>(forGroup === undefined ? null : { what: "new" });
  const close = () => setOpen(null);
  const list = useCursorList({
    queryKey: ["share-links", projectId],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listShareLinks(projectId, undefined, { cursor }, signal),
    itemsOf: linksOf,
  });
  const { items: links, reload } = list;
  const { prefs, isReady, save } = useViewPreference("shares");
  const hasDetails = prefs.showDetails ?? true;
  // Who may make a link to this work may also change one and take its address.
  const perm: Perm | undefined = list.first?._perm;

  const readAgain = () =>
    reload().catch((error: unknown) => push({ message: errorCopy(error, "Could not load share links."), tone: "urgent" }));

  const copyUrl = async (link: ShareLinkRow) => {
    try {
      const { url } = await api.getShareLinkUrl(link.id);
      // Some browsers allow it only right after a press; then it is shown to be copied.
      if (!(await copy(url))) setOpen({ what: "url", link, url });
    } catch (error) {
      push({ message: errorCopy(error, "Could not copy the link."), tone: "urgent" });
    }
  };

  const menuOf = (link: ShareLinkRow) =>
    permMenu(
      // The one of the link names Revoke; what comes from the project is added to it.
      { actions: [...(perm?.actions ?? []), ...link._perm.actions], denied: { ...link._perm.denied, ...perm?.denied } },
      [
        link.status === "active" && { label: "Copy link", needs: "share_link_create", onSelect: () => void copyUrl(link) },
        link.status !== "revoked" && { label: "Edit…", needs: "share_link_create", onSelect: () => setOpen({ what: "edit", link }) },
        (link.guestCount > 0 || link.undeliveredCount > 0) && { label: "Guests…", onSelect: () => setOpen({ what: "guests", link }) },
        link.status !== "revoked" && {
          label: "Revoke…",
          needs: "share_link_revoke",
          destructive: true,
          onSelect: () => setOpen({ what: "revoke", link }),
        },
      ],
    );

  if (list.error && !list.first) {
    return <ErrorState flat message={errorCopy(list.error, "Could not load share links.")} onRetry={() => void reload()} />;
  }
  if (list.loading || !isReady) return <SkeletonRows />;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-body-sm text-fg-secondary">A link shows a video, or a group of them, to someone without an account.</p>
      {offers(perm, "share_link_create") ? (
        <div>
          <Button
            flat
            size="sm"
            disabledReason={locked(perm, "share_link_create") ? readOnlyReason(isOwner) : undefined}
            onClick={() => setOpen({ what: "new" })}
          >
            New share link
          </Button>
        </div>
      ) : null}
      {links.length === 0 ? (
        <EmptyState flat icon={<LinkIcon strokeWidth={ICON_STROKE} />} message="No share links yet." />
      ) : (
        <>
          <CheckField checked={hasDetails} onChange={(showDetails) => save({ showDetails })}>
            Show details
          </CheckField>
          <ul aria-label="Share links" className="divide-y divide-subtle">
            {links.map((link) => {
              const Icon = link.target.type === "deliverable" ? VideoIcon : FolderIcon;
              const menu = menuOf(link);
              return (
                <li key={link.id} className="flex items-start gap-3 py-2">
                  <Icon aria-hidden="true" strokeWidth={ICON_STROKE} className="mt-1 size-4 shrink-0 text-fg-secondary" />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-caption text-fg-secondary">
                    <p className="truncate text-body-sm text-fg-primary">{nameOf(link)}</p>
                    <StatusLabel status={STATUS[link.status].tone} label={STATUS[link.status].label} />
                    {hasDetails && factsOf(link).length ? <p>{factsOf(link).join(" · ")}</p> : null}
                    {hasDetails ? <p>{historyOf(link).join(" · ")}</p> : null}
                    {hasDetails && link.guestCount > 0 ? <p>{plural(link.guestCount, "guest")}</p> : null}
                    {link.undeliveredCount > 0 ? <StatusLabel status="urgent" label="Email not delivered" /> : null}
                  </div>
                  {menu ? <ActionMenu title={nameOf(link)}>{menu}</ActionMenu> : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
      {open?.what === "new" ? (
        <ShareDialog target={{ kind: "project", projectId, group: forGroup }} onCreated={() => void readAgain()} onClose={close} />
      ) : open?.what === "url" ? (
        <LinkDialog title={nameOf(open.link)} url={open.url} onClose={close} />
      ) : open?.what === "guests" ? (
        <GuestsDialog link={open.link} onClose={close} />
      ) : open?.what === "edit" ? (
        <EditLinkDialog link={open.link} readAgain={readAgain} onClose={close} />
      ) : open?.what === "revoke" ? (
        <FormDialog
          title={`Revoke ${nameOf(open.link)}?`}
          description={`${
            open.link.guestCount === 0
              ? "Nobody has opened this link yet."
              : `${plural(open.link.guestCount, "guest")} ${open.link.guestCount === 1 ? "loses" : "lose"} access at once.`
          } Reviews that are open stay open. This cannot be undone.`}
          submitLabel="Revoke"
          destructive
          failure="Could not revoke the link. Try again."
          onClose={close}
          onSubmit={async () => {
            try {
              await api.revokeShareLink(open.link.id, open.link.rowVersion);
              push({ message: "Share link revoked.", tone: "success" });
            } finally {
              await readAgain();
            }
          }}
        />
      ) : null}
    </div>
  );
}

/** Label, last day, passcode and what it allows. What it shows never changes: that is another link. */
function EditLinkDialog({
  link,
  readAgain,
  onClose,
}: {
  link: ShareLinkRow;
  readAgain: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { push } = useToast();
  const start: LinkSettingsValue = {
    canComment: link.canComment,
    canApprove: link.canApprove,
    canDownload: link.canDownload,
    passcode: "",
    expires: link.expiresAt?.slice(0, 10) ?? "",
  };
  const [label, setLabel] = React.useState(link.label ?? "");
  const [value, setValue] = React.useState(start);
  const [isOpened, setIsOpened] = React.useState(false);
  const passcode = value.passcode.trim();
  const changes: Omit<UpdateShareLinkInput, "expectedRowVersion"> = {
    ...(label.trim() === (link.label ?? "") ? {} : { label: label.trim() || null }),
    ...(value.expires === start.expires ? {} : { expiresAt: endOfDay(value.expires) }),
    ...(isOpened ? { passcode: null } : passcode ? { passcode } : {}),
    ...(value.canComment === start.canComment ? {} : { canComment: value.canComment }),
    ...(value.canApprove === start.canApprove ? {} : { canApprove: value.canApprove }),
    ...(value.canDownload === start.canDownload ? {} : { canDownload: value.canDownload }),
  };
  // A link that has ended already keeps its day.
  const problems = { ...linkProblems(value), ...(value.expires === start.expires ? { expires: null } : {}) };
  const { check } = useFieldErrors(problems);

  return (
    <FormDialog
      title={`Edit ${nameOf(link)}`}
      submitLabel="Save"
      check={check}
      failure="Could not change the link. Try again."
      onClose={onClose}
      onSubmit={async () => {
        if (Object.keys(changes).length === 0) throw new CopyError("Nothing is changed yet.");
        try {
          await api.updateShareLink(link.id, { ...changes, expectedRowVersion: link.rowVersion });
          push({ message: "Share link changed.", tone: "success" });
        } finally {
          await readAgain();
        }
      }}
    >
      <Field label="Label (optional)">
        {(id) => <Input flat id={id} maxLength={SHARE_LINK_LABEL_LENGTH} autoComplete="off" value={label} onChange={(event) => setLabel(event.target.value)} />}
      </Field>
      <LinkSettings
        value={value}
        onChange={(change) => setValue((current) => ({ ...current, ...change }))}
        permissions={link.mode === "review" ? ["canComment", "canApprove", "canDownload"] : ["canDownload"]}
        passcodeLabel={link.hasPasscode ? "New passcode (optional)" : undefined}
        problems={problems}
      />
      {link.hasPasscode ? (
        <CheckField checked={isOpened} onChange={setIsOpened}>
          Remove the passcode
        </CheckField>
      ) : null}
      {passcode && !isOpened && link.guestCount > 0 ? (
        <p className="text-body-sm text-fg-secondary">Everyone who has opened the link has to enter the new passcode.</p>
      ) : null}
    </FormDialog>
  );
}

/** Who came through the link, and whose mail about it did not arrive. */
function GuestsDialog({ link, onClose }: { link: ShareLinkRow; onClose: () => void }) {
  const query = useQuery({ queryKey: ["share-links", "one", link.id], queryFn: () => api.getShareLink(link.id), staleTime: 0 });
  const { guests, undelivered } = query.data?.shareLink ?? {};
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent flat title={`Guests of ${nameOf(link)}`}>
        {query.error ? (
          <ErrorState flat message={errorCopy(query.error, "Could not load the guests.")} onRetry={() => void query.refetch()} />
        ) : !guests || !undelivered ? (
          <SkeletonRows rows={3} />
        ) : (
          <div className="flex flex-col gap-4 text-body-sm">
            {undelivered.length ? (
              <div>
                <StatusLabel status="urgent" label="Email not delivered" />
                <p className="break-words text-fg-primary">{undelivered.join(", ")}</p>
              </div>
            ) : null}
            {guests.length === 0 ? (
              <p className="text-fg-secondary">Nobody has opened this link yet.</p>
            ) : (
              <ul aria-label="Guests" className="divide-y divide-subtle">
                {guests.map((guest) => (
                  <li key={guest.email} className="flex flex-col py-2">
                    <span className="truncate text-fg-primary">{guest.name ?? guest.email}</span>
                    <span className="truncate text-caption text-fg-secondary">
                      {[
                        guest.name ? guest.email : null,
                        guest.verified ? "Address confirmed" : "Address not confirmed",
                        guest.lastSeenAt ? `Seen ${since(guest.lastSeenAt)} ago` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
