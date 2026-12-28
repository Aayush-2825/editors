"use client";

/** The selected frame of the draft, in one scrolling panel: details, picture, links, comments. */
import * as React from "react";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { ApiClientError } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { boardApi } from "@/lib/storyboard-api";
import { parseSeconds } from "@/lib/storyboard-frames";
import { uploadFrameImage } from "@/lib/storyboard-upload";
import { useKept, type Kept } from "@/lib/use-kept";
import type { Frame } from "@/lib/storyboard-wire";
import { BoardNotes } from "./board-notes";
import { FrameLinks } from "./frame-links";
import { FramePicture } from "./frame-picture";

const STALE = "Someone changed this frame. Your text is kept; save again to put it over theirs.";

export interface FramePanelProps {
  storyboardId: string;
  projectId: string;
  ratio: string;
  frame: Frame;
  editable: boolean;
  mayComment: boolean;
  refresh: () => Promise<unknown>;
  onDeleted: () => void;
  /** Where what was typed waits while the panel is elsewhere. */
  kept?: Kept;
}

/** Only what was typed: a field left alone follows the server, so one person's save does not undo another's. */
type Edits = Partial<Record<"shotNumber" | "caption" | "notes" | "seconds", string>>;

export function FramePanel({ storyboardId, projectId, ratio, frame, editable, mayComment, refresh, onDeleted, kept }: FramePanelProps) {
  const { push } = useToast();
  const [edits, setEdits] = useKept<Edits>(kept, `frame:${frame.id}`, {});
  // An upload takes a while: the picture is attached to the frame as it is by then.
  const rowVersion = React.useRef(frame.rowVersion);
  React.useEffect(() => {
    rowVersion.current = frame.rowVersion;
  }, [frame.rowVersion]);
  const [saving, setSaving] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const saved = {
    shotNumber: frame.shotNumber,
    caption: frame.caption,
    notes: frame.notes,
    seconds: frame.durationMs === null ? "" : String(frame.durationMs / 1000),
  };
  const value = { ...saved, ...edits };
  const dirty = (Object.keys(edits) as (keyof Edits)[]).some((key) => edits[key] !== saved[key]);
  const duration = parseSeconds(value.seconds);
  const set = (key: keyof Edits) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setEdits((now) => ({ ...now, [key]: event.target.value }));

  const act = async (work: () => Promise<unknown>, failure: string) => {
    try {
      await work();
      await refresh();
      return true;
    } catch (error) {
      const stale = error instanceof ApiClientError && error.code === "STALE_RESOURCE";
      push({ message: stale ? STALE : errorCopy(error, failure), tone: "urgent" });
      await refresh();
      return false;
    }
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || !dirty || duration === undefined) return;
    setSaving(true);
    const sent = edits;
    const isSaved = await act(
      () =>
        boardApi.updateFrame(storyboardId, frame.id, {
          ...(sent.shotNumber === undefined ? {} : { shotNumber: sent.shotNumber }),
          ...(sent.caption === undefined ? {} : { caption: sent.caption }),
          ...(sent.notes === undefined ? {} : { notes: sent.notes }),
          ...(sent.seconds === undefined ? {} : { durationMs: duration }),
          expectedRowVersion: frame.rowVersion,
        }),
      "The frame could not be saved.",
    );
    // What was typed on the way stays.
    if (isSaved) setEdits((now) => Object.fromEntries(Object.entries(now).filter(([key, text]) => sent[key as keyof Edits] !== text)));
    setSaving(false);
  };

  const replace = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    await act(async () => {
      const imageId = await uploadFrameImage(storyboardId, file);
      await boardApi.updateFrame(storyboardId, frame.id, { imageId, expectedRowVersion: rowVersion.current });
    }, "The picture could not be uploaded.");
    setUploading(false);
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <FramePicture image={frame.image} ratio={ratio} alt={frame.caption || "Frame picture"} large />
        {editable ? (
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative inline-flex min-h-11 cursor-pointer items-center rounded-control border border-control px-3 text-body-sm text-fg-primary focus-within:outline-2">
              {uploading ? "Uploading…" : frame.image?.status === "failed" ? "Retry with a picture" : frame.imageId ? "Replace picture" : "Add picture"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                disabled={uploading}
                className="absolute inset-0 cursor-pointer opacity-0"
                onChange={(event) => {
                  void replace(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
            </label>
            {frame.imageId ? (
              <Button flat variant="ghost" onClick={() => void act(() => boardApi.updateFrame(storyboardId, frame.id, { imageId: null, expectedRowVersion: frame.rowVersion }), "The picture could not be removed.")}>
                Remove picture
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <form onSubmit={save} className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Shot">{(id) => <Input flat id={id} value={value.shotNumber} maxLength={20} readOnly={!editable} onChange={set("shotNumber")} />}</Field>
          <Field label="Seconds" error={duration === undefined ? "Use a number from 0 to 600." : null}>
            {(id, invalid) => <Input flat id={id} {...invalid} inputMode="decimal" value={value.seconds} readOnly={!editable} onChange={set("seconds")} />}
          </Field>
        </div>
        <Field label="Caption">{(id) => <Textarea id={id} rows={3} maxLength={2000} value={value.caption} readOnly={!editable} onChange={set("caption")} />}</Field>
        <Field label="Notes for the team">{(id) => <Textarea id={id} rows={3} maxLength={4000} value={value.notes} readOnly={!editable} onChange={set("notes")} />}</Field>
        {editable ? (
          <div className="flex items-center justify-between gap-2">
            <p role="status" className="text-caption text-status-attention-fg">
              {dirty ? "Not saved" : ""}
            </p>
            <Button flat type="submit" loading={saving} inert={!dirty || duration === undefined}>
              Save frame
            </Button>
          </div>
        ) : null}
      </form>
      <FrameLinks storyboardId={storyboardId} projectId={projectId} frame={frame} editable={editable} refresh={refresh} />
      <section aria-label="Frame comments" className="flex flex-col gap-2">
        <h3 className="text-section text-fg-strong">Comments</h3>
        <BoardNotes storyboardId={storyboardId} frameId={frame.id} mayWrite={mayComment} kept={kept} />
      </section>
      {editable ? (
        <ConfirmButton
          flat
          variant="ghost"
          label="Delete frame"
          confirmLabel="Delete this frame"
          className="self-start"
          onConfirm={async () => {
            if (await act(() => boardApi.removeFrame(storyboardId, frame.id, frame.rowVersion), "The frame could not be deleted.")) onDeleted();
          }}
        />
      ) : null}
    </div>
  );
}
