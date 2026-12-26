"use client";

import * as React from "react";
import { FilmIcon, InboxIcon, PlusIcon } from "lucide-react";
import {
  Avatar,
  AvatarStack,
  Button,
  Card,
  ConfirmButton,
  DataTable,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTrigger,
  EmptyState,
  PageHeader,
  ReadOnlyBanner,
  SegmentedControl,
  Skeleton,
  SkeletonRows,
  StatusBadge,
  STATUS_NAMES,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  ThumbnailFrame,
  Timecode,
  ToastProvider,
  Tooltip,
  TooltipProvider,
  VersionChip,
  Well,
  useToast,
  type DataTableColumn,
  type StatusName,
} from "@/components/ui";

const SURFACES = [
  ["chrome", "bg-chrome"],
  ["canvas", "bg-canvas"],
  ["inset", "bg-inset"],
  ["surface", "bg-surface"],
  ["raised", "bg-raised"],
  ["selected", "bg-selected"],
  ["floating", "bg-floating"],
  ["media-stage", "bg-media-stage"],
] as const;

const TEXTS = [
  ["fg-strong", "text-fg-strong"],
  ["fg-primary", "text-fg-primary"],
  ["fg-secondary", "text-fg-secondary"],
  ["fg-muted", "text-fg-muted"],
  ["fg-disabled", "text-fg-disabled"],
] as const;

const VIZ = ["bg-viz-1", "bg-viz-2", "bg-viz-3", "bg-viz-4", "bg-viz-5"] as const;

const STATUS_LABEL: Record<StatusName, string> = {
  urgent: "Changes requested",
  attention: "In review",
  success: "Approved",
  progress: "Editing",
  info: "Delivered",
  neutral: "Draft",
};

interface Row {
  id: string;
  name: string;
  project: string;
  amount: number;
  status: StatusName;
}

const ROWS: Row[] = [
  { id: "1", name: "Nimbus hero 30s", project: "Spring launch", amount: 1250.5, status: "attention" },
  { id: "2", name: "Product loop 15s", project: "Spring launch", amount: 480, status: "progress" },
  { id: "3", name: "Founder story", project: "Brand film", amount: 2200, status: "success" },
];

const COLUMNS: DataTableColumn<Row>[] = [
  { id: "name", header: "Name", cell: (r) => <span className="font-semibold">{r.name}</span> },
  { id: "project", header: "Project", cell: (r) => r.project, hideOnMobile: true },
  { id: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} label={STATUS_LABEL[r.status]} /> },
  { id: "amount", header: "Amount", numeric: true, cell: (r) => `$${r.amount.toFixed(2)}` },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-h2 text-fg-strong">{title}</h2>
      {children}
    </section>
  );
}

function Row2({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-caption text-fg-muted">{label}</p>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}

function ToastDemo() {
  const toast = useToast();
  return (
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => toast.push({ message: "Saved.", tone: "success" })}>Success toast</Button>
      <Button onClick={() => toast.push({ message: "Couldn't move: this version was superseded. Showing the latest.", tone: "attention" })}>
        Refusal toast
      </Button>
      <Button onClick={() => toast.push({ message: "Something went wrong. Try again.", tone: "urgent" })}>Error toast</Button>
    </div>
  );
}

export function DesignPreview() {
  const [lens, setLens] = React.useState<"board" | "list" | "pipeline">("board");
  const [loadedMore, setLoadedMore] = React.useState(false);

  return (
    <TooltipProvider>
      <ToastProvider>
        <div data-density="comfortable" className="mx-auto flex max-w-5xl flex-col gap-10 px-gutter py-8">
          <PageHeader
            title="Design system"
            meta={<span>Dev-only preview of every primitive and state. Not available in production.</span>}
            primaryAction={{ label: "Primary action", icon: <PlusIcon aria-hidden="true" className="size-4" /> }}
            secondaryActions={[{ label: "Secondary" }, { label: "Blocked", disabledReason: "The workspace is read-only." }]}
          />

          <Section title="Surfaces and text">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
              {SURFACES.map(([name, cls]) => (
                <div key={name} className={`${cls} flex h-20 items-end rounded-tile border border-subtle p-2 text-caption text-fg-secondary`}>
                  {name}
                </div>
              ))}
            </div>
            <Card className="flex flex-col gap-1">
              {TEXTS.map(([name, cls]) => (
                <p key={name} className={`${cls} text-body`}>
                  {name}: The quick brown fox
                </p>
              ))}
            </Card>
            <div className="flex gap-2">
              {VIZ.map((cls) => (
                <div key={cls} className={`${cls} h-8 flex-1 rounded-sm`} />
              ))}
            </div>
          </Section>

          <Section title="Type scale">
            <Card className="flex flex-col gap-2">
              <p className="text-display text-fg-strong">Display 28 / 34 / 700</p>
              <p className="text-h1 text-fg-strong">H1 22 / 28 / 700</p>
              <p className="text-h2 text-fg-strong">H2 17 / 24 / 600</p>
              <p className="text-h3 text-fg-strong">H3 15 / 20 / 600</p>
              <p className="text-body text-fg-primary">Body 14 / 20 / 400 with tabular numbers 0123456789</p>
              <p className="text-body-sm text-fg-secondary">Body small 13 / 18 / 400</p>
              <p className="text-caption text-fg-muted">Caption 12 / 16 / 500</p>
              <p className="font-mono text-mono text-fg-secondary">Mono 13 / 16 / 500: v2 00:14:08</p>
            </Card>
          </Section>

          <Section title="Button">
            <Row2 label="Variants">
              <Button variant="primary">Primary</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="destructive">Destructive</Button>
            </Row2>
            <Row2 label="Loading keeps width">
              <Button variant="primary">Request review</Button>
              <Button variant="primary" loading>Request review</Button>
            </Row2>
            <Row2 label="aria-disabled with a reason (focus it, or hover)">
              <Button variant="primary" disabledReason="This version has been superseded.">Approve</Button>
              <Button inert>Inert</Button>
            </Row2>
            <Row2 label="Sizes">
              <Button size="sm">Small</Button>
              <Button>Medium</Button>
              <Button size="icon" aria-label="Add"><PlusIcon aria-hidden="true" className="size-4" /></Button>
            </Row2>
          </Section>

          <Section title="ConfirmButton">
            <Row2 label="Press once to arm for 4 seconds; Esc, blur or timeout reverts">
              <ConfirmButton label="Approve" confirmLabel="Confirm approval" onConfirm={() => undefined} />
              <ConfirmButton variant="destructive" label="Remove member" confirmLabel="Confirm removal" onConfirm={() => undefined} />
            </Row2>
          </Section>

          <Section title="StatusBadge">
            <Row2 label="Tinted (default)">
              {STATUS_NAMES.map((s) => <StatusBadge key={s} status={s} label={STATUS_LABEL[s]} />)}
            </Row2>
            <Row2 label="Solid (one hero status per page)">
              {STATUS_NAMES.map((s) => <StatusBadge key={s} status={s} label={STATUS_LABEL[s]} solid />)}
            </Row2>
            <Row2 label="On raised">
              <Well className="flex flex-wrap gap-3">
                {STATUS_NAMES.map((s) => <StatusBadge key={s} status={s} label={STATUS_LABEL[s]} />)}
              </Well>
            </Row2>
          </Section>

          <Section title="Tabs and SegmentedControl">
            <Tabs defaultValue="work">
              <TabsList>
                <TabsTrigger value="work">Work</TabsTrigger>
                <TabsTrigger value="files">Files</TabsTrigger>
                <TabsTrigger value="shares">Shares</TabsTrigger>
                <TabsTrigger value="activity">Activity</TabsTrigger>
              </TabsList>
              <TabsContent value="work"><p className="text-body text-fg-secondary">Work tab content.</p></TabsContent>
              <TabsContent value="files"><p className="text-body text-fg-secondary">Files tab content.</p></TabsContent>
              <TabsContent value="shares"><p className="text-body text-fg-secondary">Shares tab content.</p></TabsContent>
              <TabsContent value="activity"><p className="text-body text-fg-secondary">Activity tab content.</p></TabsContent>
            </Tabs>
            <SegmentedControl
              aria-label="Lens"
              value={lens}
              onChange={setLens}
              options={[
                { value: "board", label: "Board" },
                { value: "list", label: "List" },
                { value: "pipeline", label: "Pipeline" },
              ]}
            />
          </Section>

          <Section title="Card and Well (concentric radii)">
            <Card>
              <p className="mb-3 text-h3 text-fg-strong">Card, bento 24, padding 20</p>
              <Well radius="tile">Well nested at tile 8</Well>
            </Card>
            <div className="grid grid-cols-3 gap-3">
              <Well>Well 16</Well>
              <Well radius="tile">Tile 8</Well>
              <Well radius="sm">Sm 4</Well>
            </div>
          </Section>

          <Section title="DataTable">
            <Card className="p-0">
              <DataTable
                caption="Example rows"
                columns={COLUMNS}
                rows={loadedMore ? [...ROWS, { id: "4", name: "Teaser cut", project: "Brand film", amount: 90, status: "neutral" }] : ROWS}
                getRowId={(r) => r.id}
                onRowActivate={() => undefined}
                hasMore={!loadedMore}
                onLoadMore={() => setLoadedMore(true)}
              />
            </Card>
            <Row2 label="Loading">
              <div className="w-full"><DataTable caption="Loading" columns={COLUMNS} rows={[]} getRowId={(r) => r.id} loading /></div>
            </Row2>
            <Row2 label="Error with request id">
              <div className="w-full">
                <DataTable
                  caption="Error"
                  columns={COLUMNS}
                  rows={[]}
                  getRowId={(r) => r.id}
                  error={{ message: "Couldn't load payouts.", requestId: "req_8f2a91", onRetry: () => undefined }}
                />
              </div>
            </Row2>
            <Row2 label="Empty">
              <div className="w-full">
                <DataTable
                  caption="Empty"
                  columns={COLUMNS}
                  rows={[]}
                  getRowId={(r) => r.id}
                  empty={<EmptyState icon={<InboxIcon />} message="You're caught up." />}
                />
              </div>
            </Row2>
          </Section>

          <Section title="ThumbnailFrame">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              <Row2 label="Missing (no source)"><ThumbnailFrame timecodeMs={95_000} version={2} /></Row2>
              <Row2 label="Processing"><ThumbnailFrame state="processing" version={1} /></Row2>
              <Row2 label="Failed"><ThumbnailFrame state="failed" /></Row2>
              <Row2 label="Broken image"><ThumbnailFrame src="/missing-thumbnail.jpg" timecodeMs={30_000} /></Row2>
              <Row2 label="9:16"><div className="w-20"><ThumbnailFrame aspect="9:16" state="missing" /></div></Row2>
            </div>
          </Section>

          <Section title="Timecode and VersionChip">
            <Row2 label="Timecode: list, then player at 24 fps">
              <Timecode ms={74_000} />
              <Timecode ms={14_500} format="player" fps={24} />
              <Timecode ms={3_725_000} />
            </Row2>
            <Row2 label="VersionChip">
              <VersionChip number={3} latest />
              <VersionChip number={2} superseded />
              <VersionChip number={1} />
            </Row2>
          </Section>

          <Section title="Tooltip, Toast and Dialog">
            <Row2 label="Tooltip opens after 300ms or on focus">
              <Tooltip content="Review queue" shortcut="G R"><Button variant="secondary">Hover or focus me</Button></Tooltip>
            </Row2>
            <Row2 label="Toast (polite live region)"><ToastDemo /></Row2>
            <Row2 label="Dialog">
              <Dialog>
                <DialogTrigger asChild><Button variant="secondary">Open dialog</Button></DialogTrigger>
                <DialogContent
                  title="Request review"
                  description="Pick who should review this version."
                  footer={
                    <>
                      <DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose>
                      <Button variant="primary">Send request</Button>
                    </>
                  }
                >
                  <p className="text-body text-fg-secondary">Dialog body.</p>
                </DialogContent>
              </Dialog>
            </Row2>
          </Section>

          <Section title="EmptyState, Skeleton and ReadOnlyBanner">
            <EmptyState icon={<FilmIcon />} message="No deliverables yet." action={<Button variant="secondary">Upload version</Button>} />
            <Row2 label="Skeletons (appear after 150ms)">
              <Skeleton className="h-10 w-40" />
              <Skeleton className="size-10 rounded-full" />
              <div className="w-full"><SkeletonRows rows={2} /></div>
            </Row2>
            <ReadOnlyBanner message="This workspace is read-only until the unpaid invoice is settled." billingHref="/settings/billing" />
          </Section>

          <Section title="Avatar and AvatarStack">
            <Row2 label="Sizes">
              <Avatar name="Maya Chen" size="sm" />
              <Avatar name="Maya Chen" />
              <Avatar name="Maya Chen" size="lg" />
            </Row2>
            <Row2 label="Stack: max 4, then +N">
              <AvatarStack
                people={[
                  { id: "1", name: "Maya Chen" },
                  { id: "2", name: "Dev Patel" },
                  { id: "3", name: "Sam Rivera" },
                  { id: "4", name: "Lee Ortiz" },
                  { id: "5", name: "Noor Haddad" },
                  { id: "6", name: "Kai Brandt" },
                ]}
              />
            </Row2>
          </Section>
        </div>
      </ToastProvider>
    </TooltipProvider>
  );
}
