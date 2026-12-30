"use client";

/** The page of one script: the draft, with review, comments, versions and outline beside it. */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseAsString, useQueryStates } from "nuqs";
import { eachScriptBlock, SCRIPT_PRODUCTION_STATUSES, type ScriptBlock } from "@repo/shared";
import { useWorkspaceSession } from "@/components/providers";
import { DecideActions } from "@/components/review/decide-actions";
import { AskClient, OpenRequestActions, RequestReview } from "@/components/review/request-review";
import { RequestStrip } from "@/components/review/request-strip";
import { LinkDialog } from "@/components/share/link-dialog";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { ActionButton } from "@/components/ui/action-button";
import { Button, flatButtonVariants } from "@/components/ui/button";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { ErrorState } from "@/components/ui/error-state";
import { InlineSelect } from "@/components/ui/inline-select";
import { PageHeader } from "@/components/ui/page-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SidePanel } from "@/components/ui/side-panel";
import { SkeletonRows } from "@/components/ui/skeleton";
import { StatusLabel } from "@/components/ui/status-label";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { offers } from "@/lib/perm";
import { errorCopy } from "@/lib/reason-copy";
import { REVIEW_STATUS } from "@/lib/review-status";
import { sectionTitles, strippedNotice } from "@/lib/script-doc";
import { templateSections } from "@/lib/script-templates";
import type { ScriptDetail, ScriptVersionRow } from "@/lib/script-wire";
import { fetchAll } from "@/lib/use-cursor-list";
import { useMinWidth } from "@/lib/use-min-width";
import { LIVE_STATUS_LABEL, useAutoSnapshot } from "./live-script";
import { ScriptBody } from "./script-body";
import type { LiveStatus, ScriptEditorHandle } from "./script-blocknote-editor";
import { ConvertDialog, DetailsDialog, PublishDialog, SCRIPT_STATUS_LABEL } from "./script-dialogs";
import { blockLabel, DraftNotes, VersionNotes } from "./script-notes";
import { VersionDialog, VersionList } from "./script-versions";
import { CodecIcon } from "@/components/icons/codec-icons";

type Script = ScriptDetail["script"];

const APPROVAL = {
  draft: { label: "Draft", status: "neutral" },
  in_review: { label: "In review", status: "attention" },
  approved: { label: "Approved", status: "success" },
} as const;

const TABS = [
  { value: "review", label: "Review" },
  { value: "comments", label: "Comments" },
  { value: "versions", label: "Versions" },
  { value: "outline", label: "Outline" },
] as const;
type Tab = (typeof TABS)[number]["value"];

const PANEL_TITLE = "Review and history";

export function ScriptPage() {
  const scriptId = useParams<{ scriptId: string }>()?.scriptId ?? "";
  const session = useWorkspaceSession();
  const workspace = session?.currentWorkspace;
  const detail = useQuery({ queryKey: ["scripts", scriptId], queryFn: () => api.getScript(scriptId) });
  const title = detail.data?.script.title ?? "Script";

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={workspace?.workspace.name ?? "Codec Studio"}
      workspaceStatus={workspace?.workspace.status}
      breadcrumbs={[{ label: "Scripts", href: "/scripts" }, { label: title }]}
      pageTitle={title}
      user={workspace?.actor ? { name: workspace.actor.name, email: workspace.actor.email, role: workspace.actor.role ?? undefined } : undefined}
    >
      {detail.error ? (
        <ErrorState flat message={errorCopy(detail.error, "Could not load the script.")} onRetry={() => void detail.refetch()} />
      ) : !detail.data ? (
        <SkeletonRows />
      ) : (
        <ScriptWorkspace key={scriptId} detail={detail.data} userName={workspace?.actor.name ?? "Studio Member"} />
      )}
    </AppStudioFrame>
  );
}

function ScriptWorkspace({ detail, userName }: { detail: ScriptDetail; userName: string }) {
  const { script, comments } = detail;
  const perm = script._perm;
  const rowVersion = script.rowVersion;
  const { push } = useToast();
  const router = useRouter();
  const client = useQueryClient();
  const isWide = useMinWidth(1280);
  const [url] = useQueryStates({ version: parseAsString, template: parseAsString });
  const [blocks, setBlocks] = React.useState<ScriptBlock[]>([]);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [live, setLive] = React.useState<LiveStatus>("opening");
  const [handle, setHandle] = React.useState<ScriptEditorHandle | null>(null);
  // A link from the inbox names a version: its review is what was asked for.
  const [open, setOpen] = React.useState(url.version !== null);
  const [tab, setTab] = React.useState<Tab>("review");
  const [dialog, setDialog] = React.useState<"publish" | "details" | "convert" | null>(null);
  const [link, setLink] = React.useState<string | null>(null);
  const [viewing, setViewing] = React.useState<string | null>(null);

  const editable = perm.actions.includes("update");
  // An approving review also moves the script on to Approved: one word, not two. Who may move it
  // keeps the control that moves it; a reader keeps the label.
  const saidTwice = APPROVAL[script.approvalStatus].label === SCRIPT_STATUS_LABEL[script.productionStatus];
  const versions = useQuery({
    queryKey: ["scripts", script.id, "versions"],
    queryFn: async () =>
      (
        await fetchAll(
          ({ cursor, limit }) => api.listScriptVersions(script.id, { cursor, limit }),
          (page) => page.versions,
        )
      ).items,
  });
  const refresh = React.useCallback(
    () => Promise.all([client.invalidateQueries({ queryKey: ["scripts"] }), client.invalidateQueries({ queryKey: ["script-version"] })]),
    [client],
  );
  useAutoSnapshot(script.id, editable && live === "live", refresh);
  const ready = React.useCallback((editor: { handle: ScriptEditorHandle } | null) => setHandle(editor?.handle ?? null), []);
  const startWith = React.useMemo(() => (url.template ? templateSections(url.template) : undefined), [url.template]);

  const act = async (work: () => Promise<unknown>, said: string, failure: string) => {
    try {
      await work();
      push({ message: said, tone: "success" });
    } catch (error) {
      push({ message: errorCopy(error, failure), tone: "urgent" });
    }
    // After a refusal too: an old row version would be refused again.
    await refresh();
  };

  const published = versions.data?.filter((version) => version.isPublished) ?? [];
  const reviewed = published.find((version) => version.id === url.version) ?? published[0];

  const panel = (
    <div className="flex flex-col gap-4">
      <SegmentedControl aria-label="What the panel shows" options={TABS} value={tab} onChange={setTab} />
      {tab === "review" ? (
        !versions.data ? (
          <SkeletonRows />
        ) : reviewed ? (
          <Review script={script} version={reviewed} onRead={() => setViewing(reviewed.id)} refresh={refresh} />
        ) : (
          <p className="text-body-sm text-fg-muted">Publish a version to ask for a review.</p>
        )
      ) : null}
      {tab === "comments" ? (
        <Comments
          script={script}
          notes={comments}
          blocks={blocks}
          selected={selected}
          version={reviewed}
          onShow={(blockId) => handle?.show(blockId)}
          refresh={refresh}
        />
      ) : null}
      {tab === "versions" ? (
        versions.error ? (
          <ErrorState flat message={errorCopy(versions.error, "Could not load the versions.")} onRetry={() => void versions.refetch()} />
        ) : !versions.data ? (
          <SkeletonRows />
        ) : (
          <VersionList scriptId={script.id} versions={versions.data} editable={editable} onView={setViewing} refresh={refresh} />
        )
      ) : null}
      {tab === "outline" ? <Outline blocks={blocks} onShow={(blockId) => handle?.show(blockId)} /> : null}
    </div>
  );

  return (
    <div className="flex items-start gap-6">
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <PageHeader
          flat
          title={script.title}
          meta={
            <>
              {editable && saidTwice ? null : <StatusLabel {...APPROVAL[script.approvalStatus]} />}
              <span>
                <span className="sr-only">Connection: </span>
                {LIVE_STATUS_LABEL[live]}
              </span>
              {editable ? (
                <InlineSelect
                  label="Production status"
                  value={script.productionStatus}
                  options={SCRIPT_PRODUCTION_STATUSES.map((value) => ({
                    value,
                    label: SCRIPT_STATUS_LABEL[value],
                    ...(value === "approved" && script.productionStatus !== "approved" ? { blocked: "set by review" } : {}),
                  }))}
                  onChange={(productionStatus) =>
                    void act(
                      () => api.updateScript(script.id, { productionStatus, expectedRowVersion: rowVersion }),
                      "Status changed.",
                      "The status could not be changed.",
                    )
                  }
                />
              ) : saidTwice ? null : (
                <span>{SCRIPT_STATUS_LABEL[script.productionStatus]}</span>
              )}
              {script.hook ? <span>{`Hook: ${script.hook}`}</span> : null}
              {script.targetPlatform ? <span>{script.targetPlatform}</span> : null}
              {script.archivedAt ? <span>Archived</span> : null}
            </>
          }
          tools={
            <>
              {offers(perm, "publish_version") ? (
                <ActionButton flat action="publish_version" perm={perm} variant="primary" onPress={() => setDialog("publish")}>
                  Publish version
                </ActionButton>
              ) : null}
              {editable ? (
                <Button flat onClick={() => setDialog("details")}>
                  Details
                </Button>
              ) : null}
              <Button flat aria-expanded={open} onClick={() => setOpen((value) => !value)}>
                {PANEL_TITLE}
              </Button>
            </>
          }
        />
        <div className="flex flex-wrap items-center gap-2 empty:hidden">
          <ActionButton
            flat
            size="sm"
            variant="ghost"
            action="share_link_create"
            perm={perm}
            onPress={async () => {
              try {
                const { token } = await api.createScriptShareLink(script.id);
                setLink(`${window.location.origin}/share/${token}`);
              } catch (error) {
                push({ message: errorCopy(error, "The link could not be made."), tone: "urgent" });
              }
            }}
          >
            Make a client link
          </ActionButton>
          {script.convertedProjectId ? (
            <Link href={`/projects/${encodeURIComponent(script.convertedProjectId)}`} className={flatButtonVariants({ variant: "ghost", size: "sm" })}>
              Open its project
            </Link>
          ) : (
            <ActionButton flat size="sm" variant="ghost" action="convert" perm={perm} onPress={() => setDialog("convert")}>
              Make a project
            </ActionButton>
          )}
          {script.archivedAt ? (
            <ActionButton
              flat
              size="sm"
              variant="ghost"
              action="unarchive"
              perm={perm}
              onPress={() => act(() => api.setScriptArchived(script.id, false, rowVersion), "Script unarchived.", "It could not be unarchived.")}
            >
              Unarchive
            </ActionButton>
          ) : (
            <ActionButton
              flat
              size="sm"
              variant="ghost"
              action="archive"
              perm={perm}
              confirmLabel="Confirm archive"
              onPress={() => act(() => api.setScriptArchived(script.id, true, rowVersion), "Script archived.", "It could not be archived.")}
            >
              Archive
            </ActionButton>
          )}
          <ActionButton
            flat
            size="sm"
            variant="ghost"
            action="delete"
            perm={perm}
            confirmLabel="Delete for good"
            onPress={async () => {
              try {
                await api.deleteScript(script.id, rowVersion);
                push({ message: "Script deleted.", tone: "success" });
                await client.invalidateQueries({ queryKey: ["scripts"], exact: false, refetchType: "none" });
                router.push("/scripts");
              } catch (error) {
                push({ message: errorCopy(error, "The script could not be deleted."), tone: "urgent" });
              }
            }}
          >
            Delete
          </ActionButton>
        </div>
        <ScriptBody
          scriptId={script.id}
          title={script.title}
          projectId={script.projectId}
          editable={editable}
          targetSeconds={script.targetDurationSeconds}
          userName={userName}
          startWith={startWith}
          onStatusChange={setLive}
          onSelectedBlockChange={setSelected}
          onDocumentChange={setBlocks}
          onReady={ready}
        />
      </div>
      {open && isWide ? (
        <div className="sticky top-0 flex max-h-screen">
          <SidePanel title={PANEL_TITLE} onClose={() => setOpen(false)}>
            {panel}
          </SidePanel>
        </div>
      ) : null}
      {!isWide ? (
        <Drawer open={open} onOpenChange={setOpen}>
          <DrawerContent title={PANEL_TITLE}>{panel}</DrawerContent>
        </Drawer>
      ) : null}

      {dialog === "publish" ? (
        <PublishDialog
          unsaved={live !== "live"}
          onClose={() => setDialog(null)}
          onPublish={async (label) => {
            const { version, strippedBlockCount } = await api.createScriptVersion(script.id, label, "manual");
            push({ message: `v${version.versionNumber} is published.`, tone: "success" });
            if (strippedBlockCount > 0) push({ message: strippedNotice(strippedBlockCount), tone: "attention" });
            await refresh();
          }}
        />
      ) : null}
      {dialog === "details" ? <DetailsDialog script={script} refresh={refresh} onClose={() => setDialog(null)} /> : null}
      {dialog === "convert" ? <ConvertDialog script={script} sectionTitles={sectionTitles(blocks)} onClose={() => setDialog(null)} /> : null}
      {link ? <LinkDialog title="The link is ready" description="The client reads the newest version you have shown them." url={link} onClose={() => setLink(null)} /> : null}
      {viewing ? <VersionDialog versionId={viewing} onClose={() => setViewing(null)} /> : null}
    </div>
  );
}

function Review({
  script,
  version,
  onRead,
  refresh,
}: {
  script: Script;
  version: ScriptVersionRow;
  onRead: () => void;
  refresh: () => Promise<unknown>;
}) {
  const { push } = useToast();
  const read = useQuery({ queryKey: ["script-version", version.id], queryFn: async () => (await api.getScriptVersion(version.id)).version });
  if (read.error) return <ErrorState flat message={errorCopy(read.error, "Could not load this version.")} onRetry={() => void read.refetch()} />;
  if (!read.data) return <SkeletonRows />;
  // A script version's row version is its own field; the review controls read it from `_perm`, as a video's has it.
  const perm = { ...read.data._perm, rowVersion: read.data.rowVersion };
  const detail = { ...read.data, _perm: perm };
  const request = detail.openRequest;
  const available = !request && !script.archivedAt;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-body-sm text-fg-primary">{`v${detail.versionNumber} · ${detail.label}`}</p>
        <StatusLabel status={REVIEW_STATUS[detail.reviewStatus].tone} label={REVIEW_STATUS[detail.reviewStatus].label} />
        <Button flat size="sm" variant="ghost" onClick={onRead}>
          Read
        </Button>
      </div>
      {!script.projectId ? <p className="text-body-sm text-fg-muted">Add this script to a project before asking for a review.</p> : null}
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        <ActionButton
          flat
          size="sm"
          action="set_client_visible"
          perm={perm}
          onPress={async () => {
            try {
              await api.setScriptVersionVisibility(detail.id, !detail.isClientVisible, perm.rowVersion);
              push({ message: detail.isClientVisible ? "The client can no longer see this version." : "The client can see this version.", tone: "success" });
            } catch (error) {
              push({ message: errorCopy(error, "It could not be changed."), tone: "urgent" });
            }
            await refresh();
          }}
        >
          <CodecIcon name={detail.isClientVisible ? "client-visible" : "team-only"} className="size-4.5" />
          {detail.isClientVisible ? "Client can see" : "Internal only"}
        </ActionButton>
        {request ? (
          <DecideActions
            versionNumber={detail.versionNumber}
            perm={perm}
            expectedRowVersion={request.rowVersion}
            send={(input, key) => api.decideReviewRequest(request.id, input, key)}
            refresh={refresh}
          />
        ) : null}
        <RequestReview version={detail} of="script-versions" available={available && script.projectId !== null} hasPrimary refresh={refresh} />
        {available && script.projectId ? (
          <AskClient version={detail} isVisible={detail.isClientVisible} of="script-versions" hasPrimary refresh={refresh} />
        ) : null}
      </div>
      {request ? (
        <RequestStrip request={request} staff={request}>
          <OpenRequestActions request={request} of="script-versions" refresh={refresh} />
        </RequestStrip>
      ) : null}
      {detail.decisions.length > 0 ? (
        <ul aria-label="Decisions" className="flex flex-col divide-y divide-subtle">
          {detail.decisions.map((decision, at) => (
            <li key={`${decision.requestId}:${decision.createdAt}:${at}`} className="py-2 text-body-sm">
              <p className="text-fg-primary">{`${decision.by.name} ${decision.decision === "approve" ? "approved" : "asked for changes"}`}</p>
              {decision.reason ? <p className="whitespace-pre-wrap text-fg-secondary">{decision.reason}</p> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Comments({
  script,
  notes,
  blocks,
  selected,
  version,
  onShow,
  refresh,
}: {
  script: Script;
  notes: ScriptDetail["comments"];
  blocks: ScriptBlock[];
  selected: string | null;
  version: ScriptVersionRow | undefined;
  onShow: (blockId: string) => void;
  refresh: () => Promise<unknown>;
}) {
  const [on, setOn] = React.useState<"draft" | "version">("draft");
  const read = useQuery({
    queryKey: ["script-version", version?.id],
    queryFn: async () => (await api.getScriptVersion(version!.id)).version,
    enabled: on === "version" && version !== undefined,
  });

  return (
    <div className="flex flex-col gap-3">
      {version ? (
        <SegmentedControl
          aria-label="Which comments"
          options={[
            { value: "draft", label: "Draft" },
            { value: "version", label: `v${version.versionNumber}` },
          ]}
          value={on}
          onChange={setOn}
          className="self-start"
        />
      ) : null}
      {on === "draft" || !version ? (
        <DraftNotes scriptId={script.id} notes={notes} blocks={blocks} selectedBlockId={selected} perm={script._perm} onShow={onShow} refresh={refresh} />
      ) : read.error ? (
        <ErrorState flat message={errorCopy(read.error, "Could not load this version.")} onRetry={() => void read.refetch()} />
      ) : !read.data ? (
        <SkeletonRows />
      ) : (
        <VersionNotes key={read.data.id} versionId={read.data.id} content={read.data.content ?? []} perm={read.data._perm} />
      )}
    </div>
  );
}

const OUTLINE = new Set(["scriptSection", "sceneBlock", "shotBlock", "heading"]);

function Outline({ blocks, onShow }: { blocks: readonly ScriptBlock[]; onShow: (blockId: string) => void }) {
  const rows = [...eachScriptBlock(blocks)].filter((block) => OUTLINE.has(block.type));
  if (rows.length === 0) return <p className="text-body-sm text-fg-muted">Sections, scenes and shots are listed here.</p>;
  return (
    <ul className="flex flex-col">
      {rows.map((block) => (
        <li key={block.id}>
          <Button flat size="sm" variant="ghost" onClick={() => onShow(block.id)} className={block.type === "shotBlock" ? "max-w-full pl-6" : "max-w-full"}>
            <span className="truncate">{blockLabel(block)}</span>
          </Button>
        </li>
      ))}
    </ul>
  );
}
