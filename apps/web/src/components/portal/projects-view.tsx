"use client";

import * as React from "react";
import { ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import type { PortalContainerRow, PortalHierarchyResponse, PortalProjectRow } from "@/lib/api-client";
import { dueText, insideOf } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { isApproved, type PortalVideo } from "@/lib/portal";
import { VideoRow } from "./video-row";
import { CodecIcon } from "@/components/icons/codec-icons";

export interface PortalPlace {
  folder: string | null;
  project: string | null;
}

const HOME: PortalPlace = { folder: null, project: null };

export interface ProjectsViewProps {
  tree: PortalHierarchyResponse;
  videos: PortalVideo[];
  place: PortalPlace;
  onOpen: (place: PortalPlace) => void;
}

/** The folders and projects as the studio keeps them for this client, one level at a time. */
export function ProjectsView({ tree, videos, place, onOpen }: ProjectsViewProps) {
  const project = place.project === null ? null : tree.projects.find(({ id }) => id === place.project);
  const folderId = project ? project.containerId : place.folder;
  const folder = folderId === null ? null : tree.containers.find(({ id }) => id === folderId);
  if (project === undefined || (folder === undefined && !project)) {
    return (
      <div className="flex flex-col items-start gap-3">
        <h1 className="text-h2 text-fg-strong">This folder is not available to you</h1>
        <Button flat onClick={() => onOpen(HOME)}>
          All projects
        </Button>
      </div>
    );
  }

  if (project) {
    const own = videos.filter(({ deliverable }) => deliverable.projectId === project.id);
    return (
      <Place tree={tree} folder={folder ?? null} name={project.name} onOpen={onOpen}>
        <Progress project={project} videos={own} />
        {own.length ? (
          <ul aria-label={`Videos of ${project.name}`} className="divide-y divide-subtle">
            {own.map((video) => (
              <VideoRow key={video.id} video={video} />
            ))}
          </ul>
        ) : null}
      </Place>
    );
  }

  const parentId = folder?.id ?? null;
  const folders = tree.containers.filter((row) => row.parentId === parentId);
  const projects = tree.projects.filter((row) => row.containerId === parentId);
  const list =
    folders.length + projects.length === 0 ? (
      <p className="text-body text-fg-secondary">{folder ? "This folder is empty." : "Your projects will be listed here."}</p>
    ) : (
      <ul aria-label={folder ? folder.name : "Your projects"} className="divide-y divide-subtle">
        {folders.map((row) => (
          <Row key={row.id} icon={<CodecIcon name="folder-full" />} name={row.name} onPress={() => onOpen({ folder: row.id, project: null })}>
            <span className="text-body text-fg-secondary">{insideOf(row.counts)}</span>
          </Row>
        ))}
        {projects.map((row) => (
          <Row
            key={row.id}
            icon={<CodecIcon name="folder-video" />}
            name={row.name}
            onPress={() => onOpen({ folder: null, project: row.id })}
          >
            <Progress project={row} videos={videos.filter(({ deliverable }) => deliverable.projectId === row.id)} />
          </Row>
        ))}
      </ul>
    );
  return folder ? (
    <Place tree={tree} folder={folder.parentId === null ? null : (tree.containers.find(({ id }) => id === folder.parentId) ?? null)} name={folder.name} onOpen={onOpen}>
      {list}
    </Place>
  ) : (
    <Section title="Your projects">{list}</Section>
  );
}

/** A folder or a project on its own: the way back up, its name, what is in it. */
function Place({
  tree,
  folder,
  name,
  onOpen,
  children,
}: {
  tree: PortalHierarchyResponse;
  /** The folder it is in. */
  folder: PortalContainerRow | null;
  name: string;
  onOpen: (place: PortalPlace) => void;
  children: React.ReactNode;
}) {
  const above: PortalContainerRow[] = [];
  for (let at = folder; at && !above.includes(at); at = tree.containers.find(({ id }) => id === at!.parentId) ?? null) above.unshift(at);
  const heading = React.useRef<HTMLHeadingElement>(null);
  // What was pressed is gone: a keyboard or a screen reader goes on from the new name.
  React.useEffect(() => heading.current?.focus(), [name]);
  return (
    <div className="flex flex-col gap-3">
      <nav aria-label="Folders above" className="flex flex-wrap items-center gap-1">
        {[null, ...above].map((step) => (
          <span key={step?.id ?? "home"} className="flex min-w-0 items-center gap-1">
            <Button flat variant="ghost" size="sm" onClick={() => onOpen({ folder: step?.id ?? null, project: null })}>
              <span className="max-w-40 truncate">{step?.name ?? "All projects"}</span>
            </Button>
            <ChevronRightIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-3.5 shrink-0 text-fg-muted" />
          </span>
        ))}
      </nav>
      <h1 ref={heading} tabIndex={-1} className="text-h2 break-words text-fg-strong">
        {name}
      </h1>
      {children}
    </div>
  );
}

function Row({ icon, name, onPress, children }: { icon: React.ReactNode; name: string; onPress: () => void; children: React.ReactNode }) {
  return (
    <li>
      <button
        type="button"
        onClick={onPress}
        className="group/ic flex min-h-11 w-full items-center gap-3 rounded-control py-2 text-left hover:bg-raised"
      >
        <span aria-hidden="true" className="shrink-0 text-fg-secondary [&>.lucide]:size-4">
          {icon}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate text-body-lg text-fg-primary">{name}</span>
          {children}
        </span>
        <ChevronRightIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4 shrink-0 text-fg-muted" />
      </button>
    </li>
  );
}

/** "9 of 12 approved" and the same as a bar, never a percentage alone. */
function Progress({ project, videos }: { project: PortalProjectRow; videos: PortalVideo[] }) {
  const done = videos.filter(isApproved).length;
  const due = project.status === "active" ? dueText(project.dueAt) : null;
  if (videos.length === 0) return <span className="text-body text-fg-secondary">Nothing to watch yet</span>;
  return (
    <span className="flex max-w-md flex-col gap-1">
      <span className="text-body text-fg-secondary">
        {[`${done} of ${videos.length} approved`, due].filter(Boolean).join(" · ")}
      </span>
      <progress aria-hidden="true" value={done} max={videos.length} className="portal-progress" />
    </span>
  );
}
