"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BriefcaseIcon } from "lucide-react";
import { parseAsStringLiteral, useQueryStates } from "nuqs";
import { NO_CLIENT_ROOT } from "@repo/shared";
import { AccessRequestsPanel } from "@/components/projects/access-requests-panel";
import {
  Button,
  EmptyState,
  FilterBar,
  Input,
  LoadMore,
  PageHeader,
  SkeletonRows,
  UnderlineTabs,
  UnderlineTabsContent,
  UnderlineTabsList,
  UnderlineTabsTrigger,
  ViewToggle,
} from "@/components/ui";
import { api, type HierarchyClientRow } from "@/lib/api-client";
import { crumbHref, HIERARCHY_KEY, plural } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { locked, offers } from "@/lib/perm";
import { readOnlyReason } from "@/lib/reason-copy";
import { useCursorList } from "@/lib/use-cursor-list";
import { useHierarchy, usePlace } from "./hierarchy-context";
import { MyProjects } from "./my-projects";
import { NewClientDialog } from "./new-client-dialog";
import { NewProjectDialog } from "./new-project-dialog";
import { NodeCollection, type NodeItem } from "./node-collection";
import { LoadFailure } from "./not-available";
import { useLayoutMode } from "./use-layout-mode";

const clientsOf = (page: { clients: HierarchyClientRow[] }) => page.clients;
/** `new=1` is the "+ New" of the rail. */
const URL_STATE = { view: parseAsStringLiteral(["mine"]), new: parseAsStringLiteral(["1"]) };
const MINE = { title: "My projects" };
const ALL = { title: "Clients" };

/**
 * `/projects`: the clients, and My projects beside them. Someone with nothing in the tree
 * who cannot fill it either, such as a person who works on single tasks, gets My projects
 * alone, with no word of clients or folders.
 */
export function ClientsPage() {
  const queryClient = useQueryClient();
  const { perm, hasTree } = useHierarchy();
  const [url, setUrl] = useQueryStates(URL_STATE);
  const { lens, isReady, setLens } = useLayoutMode("clients");
  const [search, setSearch] = React.useState("");
  const [newClient, setNewClient] = React.useState(false);
  const words = React.useDeferredValue(search.trim());
  const list = useCursorList({
    queryKey: [...HIERARCHY_KEY, "clients", words],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) =>
      api.listHierarchyClients({ cursor, search: words || undefined }, signal),
    itemsOf: clientsOf,
    // Someone with no tree has no list of clients to read, and until that is known nobody has.
    enabled: hasTree === true,
  });
  const { first } = list;

  const canCreateProject = offers(perm, "manage_projects");
  const canCreateClient = offers(perm, "manage_team");
  usePlace(hasTree === undefined ? undefined : !hasTree || url.view === "mine" ? MINE : ALL);

  if (hasTree === undefined) return <SkeletonRows className="pt-4" />;
  if (!hasTree) {
    return (
      <div className="flex flex-col gap-6 pt-4">
        <PageHeader flat title="My projects" />
        <MyProjects />
      </div>
    );
  }

  const isOwner = perm?.actions.includes("view_billing") ?? false;
  const readOnly = (action: string) => (locked(perm, action) ? readOnlyReason(isOwner) : undefined);
  const items: NodeItem[] = [
    ...list.items.map(({ id, name, counts }) => ({ id, name, counts })),
    // It has no name to search for.
    ...(first?.unassigned && words === "" ? [{ id: NO_CLIENT_ROOT, name: "No client", counts: first.unassigned.counts }] : []),
  ].map(({ id, name, counts }) => ({
    key: id,
    title: name,
    href: crumbHref({ nodeType: "client", id }),
    icon: <BriefcaseIcon strokeWidth={ICON_STROKE} />,
    shape: "client",
    inside: counts.projects === 0 ? "No projects" : plural(counts.projects, "project"),
  }));

  return (
    <div className="flex flex-col gap-6 pt-4">
      <PageHeader
        flat
        title="Projects"
        primaryAction={
          canCreateClient && (items.length > 0 || words !== "")
            ? { label: "New client", onClick: () => setNewClient(true), disabledReason: readOnly("manage_team") }
            : undefined
        }
      />
      {canCreateProject ? (
        <AccessRequestsPanel
          onApproved={() => {
            void queryClient.invalidateQueries({ queryKey: HIERARCHY_KEY });
            void queryClient.invalidateQueries({ queryKey: ["projects"] });
          }}
        />
      ) : null}
      <UnderlineTabs
        value={url.view ?? "clients"}
        onValueChange={(view) => void setUrl({ view: view === "mine" ? "mine" : null })}
        className="flex flex-col gap-3"
      >
        <UnderlineTabsList aria-label="Projects">
          <UnderlineTabsTrigger value="clients">Clients</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="mine">My projects</UnderlineTabsTrigger>
        </UnderlineTabsList>
        <UnderlineTabsContent value="clients" className="flex flex-col gap-3">
          {list.error && !first ? (
            <LoadFailure error={list.error} onRetry={() => void list.reload()} />
          ) : !first || !isReady ? (
            <SkeletonRows />
          ) : items.length === 0 && words === "" ? (
            <EmptyState
              flat
              icon={<BriefcaseIcon strokeWidth={ICON_STROKE} />}
              message="No clients yet."
              action={
                canCreateClient ? (
                  <Button flat variant="primary" onClick={() => setNewClient(true)} disabledReason={readOnly("manage_team")}>
                    New client
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              <FilterBar className="flex-nowrap justify-between">
                <div className="w-full sm:w-64">
                  <Input
                    flat
                    type="search"
                    aria-label="Search clients"
                    placeholder="Search clients"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </div>
                <ViewToggle value={lens} onChange={setLens} />
              </FilterBar>
              {items.length === 0 ? (
                <p className="py-4 text-body-sm text-fg-secondary">
                  {list.loading ? "Searching…" : "No clients match."}
                </p>
              ) : (
                <NodeCollection label="Clients" mode={lens} items={items} />
              )}
              {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
            </>
          )}
        </UnderlineTabsContent>
        <UnderlineTabsContent value="mine">
          <MyProjects />
        </UnderlineTabsContent>
      </UnderlineTabs>
      {newClient ? <NewClientDialog onClose={() => setNewClient(false)} /> : null}
      {url.new === "1" && perm?.actions.includes("manage_projects") ? (
        <NewProjectDialog onClose={() => void setUrl({ new: null })} />
      ) : null}
    </div>
  );
}
