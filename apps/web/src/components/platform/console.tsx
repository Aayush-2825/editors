"use client";

import * as React from "react";
import { BuildingIcon } from "lucide-react";
import { WORKSPACE_STATUSES, type WorkspaceStatus } from "@repo/shared";
import { LinkDialog } from "@/components/share/link-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterBar } from "@/components/ui/filter-bar";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/select";
import { SidePanel } from "@/components/ui/side-panel";
import { StatusLabel } from "@/components/ui/status-label";
import { api, type PlatformBillingRow } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { money, storageUsed } from "@/lib/money";
import { errorCopy } from "@/lib/reason-copy";
import { useCursorList } from "@/lib/use-cursor-list";
import { useMinWidth } from "@/lib/use-min-width";
import { AccessRequests } from "./access-requests";
import { NewWorkspaceDialog } from "./new-workspace-dialog";
import { day, SETUP_FEE, WORKSPACE_STATUS } from "./status";
import { PLATFORM } from "./use-command";
import { WorkspacePanel } from "./workspace-panel";

const rowsOf = (page: { workspaces: PlatformBillingRow[] }) => page.workspaces;

const due = ({ amountsDue }: PlatformBillingRow) =>
  amountsDue.length ? amountsDue.map(({ amountCents, currency }) => money(amountCents, currency)).join(" + ") : "Nothing";

const COLUMNS: DataTableColumn<PlatformBillingRow>[] = [
  {
    id: "name",
    header: "Workspace",
    cell: (row) => (
      <span className="flex flex-col py-1">
        <span className="font-semibold break-words text-fg-strong">{row.name}</span>
        <span className="text-caption text-fg-muted">{row.slug}</span>
      </span>
    ),
  },
  { id: "status", header: "Status", cell: (row) => <StatusLabel {...WORKSPACE_STATUS[row.status]} /> },
  { id: "plan", header: "Plan", cell: (row) => row.planName, hideOnMobile: true },
  { id: "setup", header: "Setup fee", cell: (row) => SETUP_FEE[row.setupFeeStatus], hideOnMobile: true },
  { id: "storage", header: "Storage", cell: (row) => storageUsed(row.billedBytes, row.storageQuotaBytes), numeric: true, hideOnMobile: true },
  { id: "due", header: "Amount due", cell: due, numeric: true },
  {
    id: "oldest",
    header: "Oldest due",
    cell: (row) => (row.oldestDueAt ? day(row.oldestDueAt) : ""),
    numeric: true,
    hideOnMobile: true,
  },
];

/** Every agency, with its money and status (B7-PLAN §7.1). Totals only, never content. */
export function PlatformConsole() {
  const [search, setSearch] = React.useState("");
  const [status, setStatus] = React.useState<WorkspaceStatus | "">("");
  const [chosen, setChosen] = React.useState<{ id: string; slug: string; name: string } | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [invite, setInvite] = React.useState<{ name: string; url: string } | null>(null);
  const isWide = useMinWidth(1280);
  const sought = React.useDeferredValue(search.trim());

  const list = useCursorList({
    queryKey: [...PLATFORM, "billing", sought, status],
    fetchPage: (cursor: string | undefined) => api.getPlatformBilling({ cursor, search: sought || undefined, status: status || undefined }),
    itemsOf: rowsOf,
  });

  const close = () => setChosen(null);
  const panel = chosen ? <WorkspacePanel key={chosen.id} workspaceId={chosen.id} slug={chosen.slug} /> : null;
  return (
    <div className="flex min-h-full">
      <div className="flex min-w-0 flex-1 flex-col gap-4 xl:pr-4">
        <PageHeader flat title="Workspaces" primaryAction={{ label: "New workspace", onClick: () => setCreating(true) }} />
        <FilterBar>
          <Input
            flat
            type="search"
            aria-label="Search by name or address"
            placeholder="Search by name or address"
            className="w-64 max-w-full"
            value={search}
            maxLength={120}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Select aria-label="Status" className="w-auto" value={status} onChange={(event) => setStatus(event.target.value as WorkspaceStatus | "")}>
            <option value="">All statuses</option>
            {WORKSPACE_STATUSES.map((value) => (
              <option key={value} value={value}>
                {WORKSPACE_STATUS[value].label}
              </option>
            ))}
          </Select>
        </FilterBar>
        <DataTable
          caption="Workspaces"
          columns={COLUMNS}
          rows={list.items}
          getRowId={(row) => row.id}
          onRowActivate={({ id, slug, name }) => setChosen({ id, slug, name })}
          loading={list.loading}
          error={
            list.error
              ? { message: errorCopy(list.error, "The workspaces could not be loaded."), onRetry: () => void list.reload() }
              : undefined
          }
          empty={<EmptyState flat icon={<BuildingIcon strokeWidth={ICON_STROKE} />} message="No workspaces match." />}
          hasMore={list.hasMore}
          loadingMore={list.loadingMore}
          onLoadMore={list.loadMore}
        />
        <AccessRequests />
      </div>
      {chosen && isWide ? (
        <SidePanel title={chosen.name} onClose={close}>
          {panel}
        </SidePanel>
      ) : null}
      {chosen && !isWide ? (
        <Drawer open onOpenChange={(open) => (open ? undefined : close())}>
          <DrawerContent title={chosen.name}>
            <div data-density="console">{panel}</div>
          </DrawerContent>
        </Drawer>
      ) : null}
      {creating ? (
        <NewWorkspaceDialog
          onCreated={(name, url) => {
            setInvite({ name, url });
            void list.reload();
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}
      {invite ? (
        <LinkDialog title={`${invite.name} is made`} description="The owner's invitation link:" url={invite.url} onClose={() => setInvite(null)} />
      ) : null}
    </div>
  );
}
