"use client";

/** What a frame points at: a shot of a script, a task, a video. Read through the resolver. */
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { eachScriptBlock, type FrameLinksInput, type Reference, type ResolvedReference } from "@repo/shared";
import { PlayerProvider, PlayerSlot, usePlayer } from "@/components/canvas/player";
import { Button, flatButtonVariants } from "@/components/ui/button";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { versionPlaylist } from "@/lib/playback";
import { errorCopy } from "@/lib/reason-copy";
import { boardApi } from "@/lib/storyboard-api";
import type { Frame } from "@/lib/storyboard-wire";
import { fetchAll } from "@/lib/use-cursor-list";
import { blockLabel } from "@/components/scripts/script-notes";

type Kind = "script" | "task" | "video";

export interface FrameLinksProps {
  storyboardId: string;
  projectId: string;
  frame: Frame;
  editable: boolean;
  /** After a change, and after a refusal that says the frame has moved on. */
  refresh: () => Promise<unknown>;
}

const current = (frame: Frame): Omit<FrameLinksInput, "expectedRowVersion"> => ({
  script: frame.scriptId && frame.scriptBlockId ? { id: frame.scriptId, blockId: frame.scriptBlockId } : null,
  taskId: frame.taskId,
  deliverableId: frame.deliverableId,
});

const NONE: Record<Kind, Partial<FrameLinksInput>> = { script: { script: null }, task: { taskId: null }, video: { deliverableId: null } };

export function FrameLinks({ storyboardId, projectId, frame, editable, refresh }: FrameLinksProps) {
  const { push } = useToast();
  const [picking, setPicking] = React.useState<Kind | null>(null);
  const wanted: { kind: Kind; ref: Reference }[] = [
    ...(frame.scriptId && frame.scriptBlockId ? [{ kind: "script" as const, ref: { kind: "script" as const, id: frame.scriptId, blockId: frame.scriptBlockId } }] : []),
    ...(frame.taskId ? [{ kind: "task" as const, ref: { kind: "task" as const, id: frame.taskId } }] : []),
    ...(frame.deliverableId ? [{ kind: "video" as const, ref: { kind: "deliverable" as const, id: frame.deliverableId } }] : []),
  ];
  const read = useQuery({
    queryKey: ["storyboard", storyboardId, "links", wanted.map(({ ref }) => ref)],
    queryFn: async () => (await api.resolveReferences(wanted.map(({ ref }) => ref))).items,
    enabled: wanted.length > 0,
  });

  const save = async (change: Partial<FrameLinksInput>) => {
    // Read again after a refusal too, so that the next try is not over the same old version.
    try {
      await boardApi.setLinks(storyboardId, frame.id, { ...current(frame), ...change, expectedRowVersion: frame.rowVersion });
    } finally {
      await refresh();
    }
  };
  const act = async (work: () => Promise<unknown>, failure: string) => {
    try {
      await work();
    } catch (error) {
      push({ message: errorCopy(error, failure), tone: "urgent" });
      await refresh();
    }
  };

  const linked = (kind: Kind) => wanted.findIndex((one) => one.kind === kind);
  return (
    <section aria-label="Links" className="flex flex-col gap-2">
      <h3 className="text-section text-fg-strong">Links</h3>
      {(["script", "task", "video"] as const).map((kind) => {
        const at = linked(kind);
        const label = kind === "script" ? "Script shot" : kind === "task" ? "Task" : "Video";
        return (
          <div key={kind} className="flex flex-col gap-1 border-t border-subtle py-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-caption text-fg-muted">{label}</p>
              <div className="flex gap-1">
                {editable && at >= 0 ? (
                  <Button flat size="sm" variant="ghost" aria-label={`Remove ${label.toLowerCase()} link`} onClick={() => void act(() => save(NONE[kind]), "The link could not be removed.")}>
                    Remove
                  </Button>
                ) : null}
                {editable ? (
                  <Button flat size="sm" variant="ghost" aria-label={`Choose ${label.toLowerCase()}`} onClick={() => setPicking(kind)}>
                    {at >= 0 ? "Change" : "Link"}
                  </Button>
                ) : null}
              </div>
            </div>
            {at >= 0 ? <Linked item={read.data?.[at]} failed={Boolean(read.error)} /> : null}
          </div>
        );
      })}
      {editable && !frame.taskId ? (
        <Button
          flat
          size="sm"
          className="self-start"
          onClick={() =>
            void act(async () => {
              await boardApi.taskFromFrame(storyboardId, frame.id, frame.rowVersion);
              push({ message: "Task made from this frame.", tone: "success" });
              await refresh();
            }, "The task could not be made.")
          }
        >
          Make a task from this frame
        </Button>
      ) : null}
      {picking ? <Picker kind={picking} projectId={projectId} save={save} onClose={() => setPicking(null)} /> : null}
    </section>
  );
}

function Linked({ item, failed }: { item: ResolvedReference | undefined; failed: boolean }) {
  if (failed) return <p className="text-body-sm text-fg-muted">Could not be loaded.</p>;
  if (!item) return <p className="text-body-sm text-fg-muted">Loading…</p>;
  if (!item.available) return <p className="text-body-sm text-fg-muted">Not available</p>;
  if (item.kind === "task") {
    return (
      <Link href={`/tasks?project=${encodeURIComponent(item.view.projectId)}&task=${encodeURIComponent(item.view.id)}`} className={flatButtonVariants({ variant: "ghost", size: "sm", className: "max-w-full self-start" })}>
        <span className="truncate">{`${item.view.title} · ${item.view.status.label}`}</span>
      </Link>
    );
  }
  if (item.kind === "script") {
    return (
      <p className="text-body-sm text-fg-primary">
        {item.view.title}
        <span className="block text-fg-secondary">{item.view.block?.text || "Block without text"}</span>
      </p>
    );
  }
  if (item.kind === "deliverable") return <Clip view={item.view} />;
  return <p className="text-body-sm text-fg-muted">Not available</p>;
}

/** The delivered clip beside its frame: a poster and Play, no video before the press. */
function Clip({ view }: { view: Extract<ResolvedReference, { available: true; kind: "deliverable" }>["view"] }) {
  const request = React.useCallback(async () => versionPlaylist(view.version!.id), [view.version]);
  return (
    <PlayerProvider requestPlayback={request}>
      <ClipStage view={view} />
    </PlayerProvider>
  );
}

function ClipStage({ view }: { view: Extract<ResolvedReference, { available: true; kind: "deliverable" }>["view"] }) {
  const { activeId, play } = usePlayer();
  return (
    <div data-id={view.id} tabIndex={-1} className="flex flex-col gap-1">
      <p className="text-body-sm text-fg-primary">{view.name}</p>
      {view.playable && view.version ? (
        <div className="relative aspect-video w-full">
          {view.posterUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={view.posterUrl} alt="" className="size-full border border-frame object-contain" />
          ) : null}
          {activeId === view.id ? (
            <PlayerSlot />
          ) : (
            <Button flat variant="secondary" aria-label={`Play ${view.name}`} onClick={() => play({ id: view.id, title: view.name })} className="absolute bottom-2 left-2 min-h-11 min-w-11">
              Play
            </Button>
          )}
        </div>
      ) : (
        <p className="text-caption text-fg-muted">No playable version yet.</p>
      )}
    </div>
  );
}

function Picker({ kind, projectId, save, onClose }: { kind: Kind; projectId: string; save: (change: Partial<FrameLinksInput>) => Promise<unknown>; onClose: () => void }) {
  const [chosen, setChosen] = React.useState("");
  const [blockId, setBlockId] = React.useState("");
  const options = useQuery({
    queryKey: ["storyboard-pick", kind, projectId],
    queryFn: async () => {
      if (kind === "script") return (await api.listScripts(undefined, { projectId, archived: "false", limit: 100 })).scripts.map(({ id, title }) => ({ id, title }));
      if (kind === "task") return (await api.listTasks({ projectId })).tasks.map(({ id, title }) => ({ id, title }));
      return (await fetchAll((page) => api.listProjectVideos(projectId, undefined, page), (page) => page.assets)).items.map(({ id, title }) => ({ id, title }));
    },
  });
  // A script's shots are the blocks of its newest saved version.
  const blocks = useQuery({
    queryKey: ["storyboard-pick", "blocks", chosen],
    queryFn: async () => {
      const [latest] = (await api.listScriptVersions(chosen, { limit: 1 })).versions;
      if (!latest) return [];
      return [...eachScriptBlock((await api.getScriptVersion(latest.id)).version.content ?? [])].map((block) => ({ id: block.id, title: blockLabel(block) }));
    },
    enabled: kind === "script" && chosen !== "",
  });
  const title = kind === "script" ? "Link a script shot" : kind === "task" ? "Link a task" : "Link a video";
  return (
    <FormDialog
      title={title}
      submitLabel="Link"
      ready={chosen !== "" && (kind !== "script" || blockId !== "")}
      failure="It could not be linked."
      onClose={onClose}
      onSubmit={() => save(kind === "script" ? { script: { id: chosen, blockId } } : kind === "task" ? { taskId: chosen } : { deliverableId: chosen })}
    >
      {options.error ? <p className="text-body-sm text-status-urgent-fg">{errorCopy(options.error, "The list could not be loaded.")}</p> : null}
      <Field label={kind === "script" ? "Script" : kind === "task" ? "Task" : "Video"}>
        {(id) => (
          <Select
            id={id}
            value={chosen}
            onChange={(event) => {
              setChosen(event.target.value);
              setBlockId("");
            }}
          >
            <option value="">{options.data?.length === 0 ? "There is nothing to link yet" : "Choose"}</option>
            {options.data?.map((option) => (
              <option key={option.id} value={option.id}>
                {option.title}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {kind === "script" && chosen ? (
        <Field label="Shot">
          {(id) => (
            <Select id={id} value={blockId} onChange={(event) => setBlockId(event.target.value)}>
              <option value="">{blocks.data?.length === 0 ? "Save a version of this script first" : "Choose"}</option>
              {blocks.data?.map((block) => (
                <option key={block.id} value={block.id}>
                  {block.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
    </FormDialog>
  );
}
