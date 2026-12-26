"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import type { ShareLinkMode } from "@repo/shared";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Select } from "@/components/ui/select";
import { api } from "@/lib/api-client";
import { endOfDay } from "@/lib/hierarchy";
import { fetchAll, PICKER_CAP } from "@/lib/use-cursor-list";
import { useFieldErrors } from "@/lib/use-field-errors";
import { LinkDialog } from "./link-dialog";
import { linkProblems, LinkSettings, type LinkSettingsValue } from "./link-settings";

export type ShareTarget =
  | { kind: "video"; projectId: string; assetId: string; name: string }
  /** Something of the project, chosen in the dialog; `group` is chosen to start with. */
  | { kind: "project"; projectId: string; group?: string };

const WHOLE_PROJECT = "Everything the client can see";

/** Every video of the project for the picker, up to its cap, and its groups. */
async function pickable(projectId: string) {
  const [videos, { folders }] = await Promise.all([
    fetchAll((page) => api.listProjectVideos(projectId, undefined, page), (page) => page.assets),
    api.listProjectFolders(projectId),
  ]);
  return { videos: videos.items, cut: videos.truncated, groups: folders.map((folder) => folder.name) };
}

/** The one way to make a link: for a video, a group of them, or all that a client may see of a project. */
export function ShareDialog({
  target,
  onCreated,
  onClose,
}: {
  target: ShareTarget;
  onCreated?: () => void;
  onClose: () => void;
}) {
  const [url, setUrl] = React.useState<string | null>(null);
  const created = React.useRef(false);
  const isPicked = target.kind === "project";
  const [scope, setScope] = React.useState<"video" | "folder">(isPicked && target.group !== undefined ? "folder" : "video");
  const [chosenVideo, setVideo] = React.useState<string | null>(null);
  const [group, setGroup] = React.useState((isPicked && target.group) || "");
  const [mode, setMode] = React.useState<ShareLinkMode>("review");
  const [settings, setSettings] = React.useState<LinkSettingsValue>({
    canComment: true,
    canApprove: false,
    canDownload: false,
    passcode: "",
    expires: "",
  });
  const choices = useQuery({
    queryKey: ["share-choices", target.projectId],
    queryFn: () => pickable(target.projectId),
    enabled: isPicked,
  }).data;
  const video = isPicked ? (chosenVideo ?? choices?.videos[0]?.id) : target.assetId;
  const isReview = mode === "review";
  const { errors, check } = useFieldErrors({
    video:
      scope === "folder" || video !== undefined
        ? null
        : choices?.videos.length === 0
          ? "This project has no videos yet. Share a group instead, or upload one first."
          : "Choose a video.",
    ...linkProblems(settings),
  });

  if (url) {
    return <LinkDialog title="The link is ready" description="You can copy it again from the project's shares." url={url} onClose={onClose} />;
  }
  return (
    <FormDialog
      title={isPicked ? "New share link" : `Share ${target.name}`}
      description="A link shows it to someone without an account."
      submitLabel="Create link"
      check={check}
      failure="Could not create the link. Try again."
      // It closes itself after sending; by then there is an address to show.
      onClose={() => (created.current ? undefined : onClose())}
      onSubmit={async () => {
        const passcode = settings.passcode.trim();
        const { token } = await api.createShareLink({
          scope,
          mode,
          projectId: target.projectId,
          ...(scope === "video" ? { assetId: video } : group ? { folderName: group } : {}),
          canComment: isReview && settings.canComment,
          canApprove: isReview && settings.canApprove,
          canDownload: settings.canDownload,
          ...(passcode ? { passcode } : {}),
          ...(settings.expires ? { expiresAt: endOfDay(settings.expires) } : {}),
        });
        created.current = true;
        setUrl(`${window.location.origin}/share/${token}`);
        onCreated?.();
      }}
    >
      {isPicked ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Shows">
            {(id) => (
              <Select id={id} value={scope} onChange={(event) => setScope(event.target.value as "video" | "folder")}>
                <option value="video">One video</option>
                <option value="folder">A group of videos</option>
              </Select>
            )}
          </Field>
          {scope === "video" ? (
            <Field label="Video" error={errors.video}>
              {(id, invalid) => (
                <Select id={id} {...invalid} value={video ?? ""} onChange={(event) => setVideo(event.target.value)}>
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
                  <option value="">{WHOLE_PROJECT}</option>
                  {[...new Set([...(target.group ? [target.group] : []), ...(choices?.groups ?? [])])].map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
        </div>
      ) : null}
      {scope === "video" && choices?.cut ? (
        <p className="text-caption text-fg-muted">{`Only the first ${PICKER_CAP} videos are listed.`}</p>
      ) : null}
      <Field label="Mode">
        {(id) => (
          <Select id={id} value={mode} onChange={(event) => setMode(event.target.value as ShareLinkMode)}>
            <option value="review">Review</option>
            <option value="presentation">Presentation, to watch only</option>
          </Select>
        )}
      </Field>
      <LinkSettings
        value={settings}
        onChange={(change) => setSettings((current) => ({ ...current, ...change }))}
        permissions={isReview ? ["canComment", "canApprove", "canDownload"] : ["canDownload"]}
      />
    </FormDialog>
  );
}
