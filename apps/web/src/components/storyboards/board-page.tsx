"use client";

/** `/storyboards/:storyboardId`: the draft's frames, with one panel beside them for a frame or for review. */
import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseAsString, useQueryStates } from "nuqs";
import { useWorkspaceSession } from "@/components/providers";
import { LinkDialog } from "@/components/share/link-dialog";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { ActionButton } from "@/components/ui/action-button";
import { Button, flatButtonVariants } from "@/components/ui/button";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { ErrorState } from "@/components/ui/error-state";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { InlineSelect } from "@/components/ui/inline-select";
import { InlineText } from "@/components/ui/inline-text";
import { PageHeader } from "@/components/ui/page-header";
import { SidePanel } from "@/components/ui/side-panel";
import { SkeletonRows } from "@/components/ui/skeleton";
import { StatusLabel } from "@/components/ui/status-label";
import { useToast } from "@/components/ui/toast";
import { CheckField } from "@/components/share/link-settings";
import { offers } from "@/lib/perm";
import { errorCopy } from "@/lib/reason-copy";
import { REVIEW_STATUS } from "@/lib/review-status";
import { boardApi } from "@/lib/storyboard-api";
import { differsFromVersion, moveTarget } from "@/lib/storyboard-frames";
import { uploadFrameImage } from "@/lib/storyboard-upload";
import type { Board, Frame } from "@/lib/storyboard-wire";
import { fetchAll } from "@/lib/use-cursor-list";
import { useMinWidth } from "@/lib/use-min-width";
import { BoardNotes } from "./board-notes";
import { BoardReview } from "./board-review";
import { FrameGrid } from "./frame-grid";
import { FramePanel } from "./frame-panel";

export function BoardPage() {
  const storyboardId = useParams<{ storyboardId: string }>()?.storyboardId ?? "";
  const workspace = useWorkspaceSession()?.currentWorkspace;
  const board = useQuery({ queryKey: ["storyboard", storyboardId], queryFn: async () => (await boardApi.get(storyboardId)).storyboard });
  const title = board.data?.title ?? "Storyboard";

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={workspace?.workspace.name ?? "Codec Studio"}
      workspaceStatus={workspace?.workspace.status}
      breadcrumbs={[...(board.data ? [{ label: "Storyboards", href: `/projects/${encodeURIComponent(board.data.projectId)}/storyboards` }] : []), { label: title }]}
      pageTitle={title}
      user={workspace?.actor ? { name: workspace.actor.name, email: workspace.actor.email, role: workspace.actor.role ?? undefined } : undefined}
    >
      {board.error ? (
        <ErrorState flat message={errorCopy(board.error, "Could not load the board.")} onRetry={() => void board.refetch()} />
      ) : !board.data ? (
        <SkeletonRows />
      ) : (
        <BoardWorkspace key={storyboardId} board={board.data} />
      )}
    </AppStudioFrame>
  );
}

/** What the right side shows: nothing, a frame of the draft, or review and history. */
type Panel = { frameId: string } | "review" | null;

function BoardWorkspace({ board }: { board: Board }) {
  const { push } = useToast();
  const router = useRouter();
  const client = useQueryClient();
  const isWide = useMinWidth(1280);
  const [url, setUrl] = useQueryStates({ version: parseAsString });
  const [panel, setPanel] = React.useState<Panel>(url.version ? "review" : null);
  const [dialog, setDialog] = React.useState<"publish" | "link" | null>(null);
  const [link, setLink] = React.useState<string | null>(null);
  const [said, setSaid] = React.useState("");
  const [adding, setAdding] = React.useState(false);
  const [kept] = React.useState(() => new Map<string, unknown>());
  const moving = React.useRef(false);
  const perm = board._perm;
  const editable = perm.actions.includes("update") && !board.archivedAt;
  const id = board.id;

  const frames = useQuery({
    queryKey: ["storyboard", id, "frames"],
    queryFn: async () => (await boardApi.frames(id)).frames,
    // A picture is being worked on: ask again until it is ready or has failed.
    refetchInterval: ({ state }) => (state.data?.some((frame) => frame.image?.status === "uploading") ? 2000 : false),
  });
  const versions = useQuery({
    queryKey: ["storyboard", id, "versions"],
    queryFn: async () => (await fetchAll((page) => boardApi.versions(id, page), (page) => page.versions)).items,
  });
  const latest = versions.data?.[0];
  const viewed = versions.data?.find((version) => version.id === url.version);
  const published = useQuery({
    queryKey: ["storyboard", id, "version", (viewed ?? latest)?.id],
    queryFn: () => boardApi.getVersion((viewed ?? latest)!.id),
    enabled: Boolean(viewed ?? latest),
  });
  const refresh = React.useCallback(() => client.invalidateQueries({ queryKey: ["storyboard", id] }), [client, id]);

  const list = frames.data ?? [];
  const selected = panel && panel !== "review" ? list.find((frame) => frame.id === panel.frameId) : undefined;
  const hasNewWork =
    versions.data !== undefined && frames.data !== undefined && (!latest || (published.data !== undefined && !viewed && differsFromVersion(list, published.data.frames)));

  const act = async (work: () => Promise<unknown>, failure: string) => {
    try {
      await work();
      return true;
    } catch (error) {
      push({ message: errorCopy(error, failure), tone: "urgent" });
      return false;
    } finally {
      await refresh();
    }
  };

  /** One frame for each picture, in the order they were given. */
  const addPictures = async (files: readonly File[]) => {
    const pictures = files.filter((file) => file.type.startsWith("image/"));
    if (!editable || viewed || pictures.length === 0) return;
    setAdding(true);
    for (const file of pictures) {
      const added = await act(async () => {
        const imageId = await uploadFrameImage(id, file);
        await boardApi.addFrame(id, { imageId });
      }, "The picture could not be added.");
      if (!added) break;
    }
    setAdding(false);
  };
  const paste = React.useRef(addPictures);
  React.useEffect(() => {
    paste.current = addPictures;
  });
  React.useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const files = [...(event.clipboardData?.files ?? [])];
      // Text pasted into a field is the field's.
      if (files.length === 0) return;
      event.preventDefault();
      void paste.current(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  const move = async (frameId: string, to: number) => {
    const target = moveTarget(list, frameId, to);
    const frame = list.find((one) => one.id === frameId);
    // One at a time: the next is counted from what the server says after this one.
    if (!target || !frame || moving.current) return;
    moving.current = true;
    // Shown where it goes at once, then read back.
    client.setQueryData<Frame[]>(["storyboard", id, "frames"], (now) => {
      const others = (now ?? []).filter((one) => one.id !== frameId);
      others.splice(to, 0, frame);
      return others;
    });
    if (await act(() => boardApi.moveFrame(id, frameId, { ...target, expectedRowVersion: frame.rowVersion }), "The frame could not be moved.")) {
      setSaid(`Frame moved to position ${to + 1} of ${list.length}.`);
    }
    moving.current = false;
  };

  const panelTitle = panel === "review" ? "Review and history" : "Frame";
  const panelBody =
    panel === "review" ? (
      <div className="flex flex-col gap-6">
        {viewed ?? latest ? (
          <BoardReview key={(viewed ?? latest)!.id} version={(viewed ?? latest)!} isArchived={board.archivedAt !== null} refresh={refresh} kept={kept} />
        ) : (
          <p className="text-body-sm text-fg-muted">Publish a version to ask for a review.</p>
        )}
        <section aria-label="Draft comments" className="flex flex-col gap-2">
          <h3 className="text-section text-fg-strong">Draft comments</h3>
          <BoardNotes
            storyboardId={id}
            frameId={null}
            mayWrite={perm.actions.includes("comment_internal")}
            frameName={(frameId) => {
              const at = list.findIndex((frame) => frame.id === frameId);
              return at < 0 ? undefined : `Shot ${list[at]!.shotNumber || at + 1}`;
            }}
            kept={kept}
          />
        </section>
      </div>
    ) : selected ? (
      <FramePanel
        key={selected.id}
        storyboardId={id}
        projectId={board.projectId}
        ratio={board.aspectRatio}
        frame={selected}
        editable={editable}
        mayComment={perm.actions.includes("comment_internal")}
        refresh={refresh}
        onDeleted={() => setPanel(null)}
        kept={kept}
      />
    ) : null;
  const open = panel === "review" || selected !== undefined;

  return (
    <div className="flex items-start gap-6">
      <div
        className="flex min-w-0 flex-1 flex-col gap-4"
        onDragOver={(event) => {
          if (editable && event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          void addPictures([...event.dataTransfer.files]);
        }}
      >
        <PageHeader
          flat
          title={board.title}
          meta={
            <>
              <StatusLabel status={REVIEW_STATUS[board.status].tone} label={REVIEW_STATUS[board.status].label} />
              {versions.data?.length ? (
                <InlineSelect
                  label="Version shown"
                  value={viewed?.id ?? "draft"}
                  options={[{ value: "draft", label: "Draft" }, ...versions.data.map((version) => ({ value: version.id, label: `v${version.versionNumber}` }))]}
                  onChange={(value) => {
                    void setUrl({ version: value === "draft" ? null : value });
                    setPanel(value === "draft" ? null : "review");
                  }}
                />
              ) : (
                <span>Draft</span>
              )}
              <span>{board.aspectRatio}</span>
              {board.archivedAt ? <span>Archived</span> : null}
              {editable ? (
                <InlineText
                  label="Board title"
                  value={board.title}
                  maxLength={200}
                  onCommit={(title) => act(() => boardApi.update(id, { title, expectedRowVersion: board.rowVersion }), "The board could not be renamed.")}
                  className="max-w-xs"
                />
              ) : null}
            </>
          }
          tools={
            <>
              {offers(perm, "publish_version") && hasNewWork ? (
                <ActionButton flat action="publish_version" perm={perm} variant="primary" onPress={() => setDialog("publish")}>
                  Publish version
                </ActionButton>
              ) : null}
              <Button flat aria-expanded={panel === "review"} onClick={() => setPanel((now) => (now === "review" ? null : "review"))}>
                Review and history
              </Button>
            </>
          }
        />
        <div className="flex flex-wrap items-center gap-2 empty:hidden">
          {editable && !viewed ? (
            <>
              <Button flat loading={adding} onClick={() => void act(() => boardApi.addFrame(id, {}), "The frame could not be added.")}>
                Add frame
              </Button>
              <label className="relative inline-flex min-h-11 cursor-pointer items-center rounded-control border border-control px-3 text-body-sm text-fg-primary focus-within:outline-2">
                Add pictures
                <input
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp"
                  className="absolute inset-0 cursor-pointer opacity-0"
                  onChange={(event) => {
                    void addPictures([...(event.target.files ?? [])]);
                    event.target.value = "";
                  }}
                />
              </label>
            </>
          ) : null}
          {perm.actions.includes("export") ? (
            <a href={boardApi.shotListUrl(id)} className={flatButtonVariants({ variant: "ghost" })}>
              Shot list (CSV)
            </a>
          ) : null}
          <ActionButton flat variant="ghost" action="share_link_create" perm={perm} onPress={() => setDialog("link")}>
            Make a client link
          </ActionButton>
          {board.archivedAt ? (
            <ActionButton flat variant="ghost" action="unarchive" perm={perm} onPress={async () => void (await act(() => boardApi.setArchived(id, false, board.rowVersion), "It could not be unarchived."))}>
              Unarchive
            </ActionButton>
          ) : (
            <ActionButton
              flat
              variant="ghost"
              action="archive"
              perm={perm}
              confirmLabel="Confirm archive"
              onPress={async () => void (await act(() => boardApi.setArchived(id, true, board.rowVersion), "It could not be archived."))}
            >
              Archive
            </ActionButton>
          )}
          <ActionButton
            flat
            variant="ghost"
            action="delete"
            perm={perm}
            confirmLabel="Delete for good"
            onPress={async () => {
              try {
                await boardApi.remove(id, board.rowVersion);
                push({ message: "Board deleted.", tone: "success" });
                router.push(`/projects/${encodeURIComponent(board.projectId)}/storyboards`);
              } catch (error) {
                push({ message: errorCopy(error, "The board could not be deleted."), tone: "urgent" });
                await refresh();
              }
            }}
          >
            Delete
          </ActionButton>
        </div>
        <p role="status" className="sr-only">
          {said}
        </p>
        {viewed ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-body-sm text-fg-secondary">
              <p>{`Reading v${viewed.versionNumber}. A published version cannot be changed.`}</p>
              <Button
                flat
                size="sm"
                variant="ghost"
                onClick={() => {
                  void setUrl({ version: null });
                  setPanel(null);
                }}
              >
                Back to draft
              </Button>
            </div>
            {published.error ? (
              <ErrorState flat message={errorCopy(published.error, "Could not load this version.")} onRetry={() => void published.refetch()} />
            ) : !published.data ? (
              <SkeletonRows />
            ) : (
              <FrameGrid frames={published.data.frames} ratio={published.data.version.aspectRatio} selectedId={null} onSelect={() => setPanel("review")} />
            )}
          </>
        ) : frames.error ? (
          <ErrorState flat message={errorCopy(frames.error, "Could not load the frames.")} onRetry={() => void frames.refetch()} />
        ) : !frames.data ? (
          <SkeletonRows />
        ) : list.length === 0 ? (
          <p className="text-body-sm text-fg-muted">{editable ? "No frames yet. Paste or drop pictures, or add a frame." : "No frames yet."}</p>
        ) : (
          <>
            <FrameGrid frames={list} ratio={board.aspectRatio} selectedId={selected?.id ?? null} onSelect={(frameId) => setPanel({ frameId })} onMove={editable ? move : undefined} />
            {editable ? <p className="text-caption text-fg-muted">Drag a frame to move it, or select it and press Alt with the left or right arrow.</p> : null}
          </>
        )}
      </div>
      {open && isWide ? (
        <div className="sticky top-0 flex max-h-screen">
          <SidePanel key={panelTitle} title={panelTitle} onClose={() => setPanel(null)}>
            {panelBody}
          </SidePanel>
        </div>
      ) : null}
      {!isWide ? (
        <Drawer open={open} onOpenChange={(next) => !next && setPanel(null)}>
          <DrawerContent title={panelTitle}>{panelBody}</DrawerContent>
        </Drawer>
      ) : null}
      {dialog === "publish" ? (
        <PublishBoard
          onClose={() => setDialog(null)}
          onPublish={async (label) => {
            const { version } = await boardApi.publish(id, label);
            push({ message: `v${version.versionNumber} is published. The client cannot see it until you show it.`, tone: "success" });
            await refresh();
          }}
        />
      ) : null}
      {dialog === "link" ? <ShareBoard storyboardId={id} onClose={() => setDialog(null)} onMade={setLink} /> : null}
      {link ? <LinkDialog title="The link is ready" description="The client sees the newest version you have shown them." url={link} onClose={() => setLink(null)} /> : null}
    </div>
  );
}

function PublishBoard({ onPublish, onClose }: { onPublish: (label: string) => Promise<unknown>; onClose: () => void }) {
  const [label, setLabel] = React.useState("");
  return (
    <FormDialog title="Publish a version" description="A fixed copy of the frames as they are now." submitLabel="Publish" ready={label.trim() !== ""} failure="It could not be published." onClose={onClose} onSubmit={() => onPublish(label.trim())}>
      <Field label="What changed?">{(fieldId) => <Input flat id={fieldId} value={label} maxLength={200} onChange={(event) => setLabel(event.target.value)} />}</Field>
    </FormDialog>
  );
}

function ShareBoard({ storyboardId, onMade, onClose }: { storyboardId: string; onMade: (url: string) => void; onClose: () => void }) {
  const [canApprove, setCanApprove] = React.useState(true);
  const [canDownload, setCanDownload] = React.useState(false);
  return (
    <FormDialog
      title="Make a client link"
      description="It opens the versions you have shown to the client, and nothing else of the project."
      submitLabel="Create link"
      failure="The link could not be made."
      onClose={onClose}
      onSubmit={async () => {
        const { token } = await boardApi.createShareLink(storyboardId, { canApprove, canDownload });
        onMade(`${window.location.origin}/share/${token}`);
      }}
    >
      <CheckField checked={canApprove} onChange={setCanApprove}>
        May approve
      </CheckField>
      <CheckField checked={canDownload} onChange={setCanDownload}>
        May download a PDF
      </CheckField>
    </FormDialog>
  );
}
