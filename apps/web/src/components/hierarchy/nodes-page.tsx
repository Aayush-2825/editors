"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, EmptyState, FilterBar, LoadMore, PageHeader, SkeletonRows, useToast, ViewToggle } from "@/components/ui";
import { api, type HierarchyNodesResponse, type HierarchyPlace } from "@/lib/api-client";
import { crumbHref, dueText, HIERARCHY_KEY, insideOf, keyOfPlace, plural, PROJECT_STATUS } from "@/lib/hierarchy";
import { locked, offers } from "@/lib/perm";
import { readOnlyReason } from "@/lib/reason-copy";
import { useCursorList } from "@/lib/use-cursor-list";
import { useHierarchy, usePlace } from "./hierarchy-context";
import { LoadFailure } from "./not-available";
import { NameDialog } from "./name-dialog";
import { NewProjectDialog } from "./new-project-dialog";
import { NodeCollection, type NodeItem } from "./node-collection";
import { useLayoutMode } from "./use-layout-mode";
import { containerOf } from "./use-node-actions";
import { CodecArt } from "@/components/icons/codec-art";
import { CodecIcon } from "@/components/icons/codec-icons";

const projectsOf = (page: HierarchyNodesResponse) => page.projects;

/** What is directly under a client, or in a folder: folders by name, then projects by their last change. */
export function NodesPage({ place }: { place: HierarchyPlace }) {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { perm, actions } = useHierarchy();
  const { lens, isReady, setLens } = useLayoutMode("containers");
  const [creating, setCreating] = React.useState<"project" | "folder" | null>(null);
  const list = useCursorList({
    queryKey: [...HIERARCHY_KEY, "nodes", keyOfPlace(place)],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listHierarchyNodes({ ...place, cursor }, signal),
    itemsOf: projectsOf,
  });
  const { first } = list;
  const path = first?.path;
  usePlace(React.useMemo(() => (path ? { path } : undefined), [path]));

  // One per folder that is being made, so that a retry after a lost answer makes no second one.
  const [folderKey, setFolderKey] = React.useState("");
  const openFolder = () => {
    setFolderKey(crypto.randomUUID());
    setCreating("folder");
  };

  if (list.error && !first) return <LoadFailure error={list.error} onRetry={() => void list.reload()} />;
  if (list.loading || !first || !path || !isReady) return <SkeletonRows />;

  const [client] = path;
  const canCreate = offers(perm, "manage_projects");
  const isOwner = perm?.actions.includes("view_billing") ?? false;
  const disabledReason = locked(perm, "manage_projects") ? readOnlyReason(isOwner) : undefined;
  const items: NodeItem[] = [
    ...first.containers.map((folder) => ({
      key: folder.id,
      title: folder.name,
      href: crumbHref(folder),
      icon: <CodecIcon name={folder.counts.containers + folder.counts.projects > 0 ? "folder-full" : "folder"} />,
      shape: folder.counts.containers + folder.counts.projects > 0 ? ("folder" as const) : ("empty-folder" as const),
      inside: insideOf(folder.counts),
      menu: actions.menuFor(folder, path),
      dragProps: {
        ...actions.dragFor(folder, path),
        ...actions.dropFor(`page:${folder.id}`, [...path, { nodeType: folder.nodeType, id: folder.id, name: folder.name }]),
      },
    })),
    ...list.items.map((project) => ({
      key: project.id,
      title: project.name,
      href: crumbHref(project),
      icon: <CodecIcon name="folder-video" />,
      shape: "project" as const,
      inside: plural(project.counts.videos, "video"),
      status: PROJECT_STATUS[project.status],
      due: dueText(project.dueAt),
      menu: actions.menuFor(project, path),
      dragProps: actions.dragFor(project, path),
    })),
  ];
  const newFolder = (
    <Button flat onClick={openFolder} disabledReason={disabledReason}>
      New folder
    </Button>
  );

  return (
    <div className="flex flex-col gap-6 pt-4">
      <PageHeader
        flat
        title={path.at(-1)!.name}
        primaryAction={canCreate ? { label: "New project", onClick: () => setCreating("project"), disabledReason } : undefined}
        secondaryActions={canCreate && items.length > 0 ? [{ label: "New folder", onClick: openFolder, disabledReason }] : []}
      />
      {items.length === 0 ? (
        <EmptyState
          flat
          icon={<CodecArt name="empty-folder" />}
          message="Nothing here yet."
          action={canCreate ? newFolder : undefined}
        />
      ) : (
        <div className="flex flex-col gap-3">
          <FilterBar className="justify-end">
            <ViewToggle value={lens} onChange={setLens} />
          </FilterBar>
          <NodeCollection label={`In ${path.at(-1)!.name}`} mode={lens} items={items} />
          {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
        </div>
      )}
      {creating === "folder" ? (
        <NameDialog
          title="New folder"
          label="Folder name"
          submitLabel="Create folder"
          maxLength={140}
          onClose={() => setCreating(null)}
          onSubmit={async (name) => {
            await api.createContainer({ ...place, name }, folderKey);
            push({ message: "Folder created.", tone: "success" });
            void queryClient.invalidateQueries({ queryKey: HIERARCHY_KEY });
          }}
        />
      ) : null}
      {creating === "project" ? (
        <NewProjectDialog
          place={{ client: { id: client!.id, name: client!.name }, containerId: containerOf(path) }}
          onClose={() => setCreating(null)}
        />
      ) : null}
    </div>
  );
}
