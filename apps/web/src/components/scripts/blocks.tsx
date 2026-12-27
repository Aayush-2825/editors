"use client";

/**
 * The studio's blocks. What shows another object stores its id alone. The properties a block
 * had before that (a typed title, a pasted address) stay in the schema, or the editor would
 * drop them from documents that have them; a new block leaves them empty.
 */
import * as React from "react";
import { createReactBlockSpec } from "@blocknote/react";
import type { Reference } from "@repo/shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { safeHref } from "@/lib/safe-href";
import { fileIdsOf } from "@/lib/script-doc";
import { MediaCard } from "./media-card";

/** What a block asks of whoever holds the editor. */
export const BlockActionsContext = React.createContext<{ linkFootage: (blockId: string) => void }>({ linkFootage: () => {} });

const FIELD =
  "rounded-control border border-control bg-transparent px-2 py-1 text-body-sm text-fg-primary placeholder:text-fg-muted pointer-coarse:min-h-11";

/** A property typed into the block itself. */
function Field({
  label,
  value,
  editable,
  onChange,
  className,
}: {
  label: string;
  value: string;
  editable: boolean;
  onChange: (value: string) => void;
  className?: string;
}) {
  if (!editable) return value ? <span className="text-body-sm text-fg-secondary">{`${label}: ${value}`}</span> : null;
  return (
    <input
      type="text"
      aria-label={label}
      placeholder={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      // The editor takes keys for itself, or a Backspace here would take the block away.
      onKeyDown={(event) => event.stopPropagation()}
      className={`${FIELD} ${className ?? "w-32"}`}
    />
  );
}

/** A card from before ids: its typed words, and its address only where that is a real one. */
function OlderCard({ title, url }: { title: string; url: string }) {
  const href = safeHref(url);
  return (
    <p className="py-2 text-body-sm text-fg-secondary">
      {`Older card: ${title || "Untitled"}`}
      {href ? (
        <>
          {" "}
          <a href={href} target="_blank" rel="noreferrer noopener" className="text-fg-strong underline">
            Open address
          </a>
        </>
      ) : null}
    </p>
  );
}

const Empty = () => <p className="py-2 text-body-sm text-fg-muted">Empty card. Remove it and add one from the / menu.</p>;

function CardBlock({ reference, title, url }: { reference: Reference | null; title: string; url: string }) {
  return (
    <div contentEditable={false} className="w-full border-y border-subtle">
      {reference ? <MediaCard reference={reference} /> : title || url ? <OlderCard title={title} url={url} /> : <Empty />}
    </div>
  );
}

export const scriptSectionBlock = createReactBlockSpec(
  {
    type: "scriptSection" as const,
    propSchema: { title: { default: "" }, durationSeconds: { default: "" }, notes: { default: "" } },
    content: "none" as const,
  },
  {
    render: ({ block, editor }) => {
      const set = (props: Record<string, string>) => editor.updateBlock(block, { props });
      return (
        <div contentEditable={false} className="flex w-full flex-col gap-1 py-2">
          <div className="flex flex-wrap items-center gap-2">
            {editor.isEditable ? (
              <Field label="Section title" value={block.props.title} editable onChange={(title) => set({ title })} className="min-w-0 flex-1 font-semibold" />
            ) : (
              <p className="min-w-0 flex-1 text-section text-fg-strong">{block.props.title || "Untitled section"}</p>
            )}
            <Field label="Seconds" value={block.props.durationSeconds} editable={editor.isEditable} onChange={(durationSeconds) => set({ durationSeconds })} className="w-24" />
          </div>
          <Field label="Team notes" value={block.props.notes} editable={editor.isEditable} onChange={(notes) => set({ notes })} className="w-full" />
        </div>
      );
    },
  },
);

export const sceneBlock = createReactBlockSpec(
  {
    type: "sceneBlock" as const,
    propSchema: { location: { default: "" }, timeOfDay: { default: "" } },
    content: "inline" as const,
  },
  {
    render: ({ block, editor, contentRef }) => (
      <div className="w-full border-t border-subtle pt-3">
        <div contentEditable={false} className="flex flex-wrap items-center gap-2">
          <span className="text-caption text-fg-muted">Scene</span>
          <Field label="Location" value={block.props.location} editable={editor.isEditable} onChange={(location) => editor.updateBlock(block, { props: { location } })} />
          <Field label="Time of day" value={block.props.timeOfDay} editable={editor.isEditable} onChange={(timeOfDay) => editor.updateBlock(block, { props: { timeOfDay } })} />
        </div>
        <div ref={contentRef} className="min-w-0 text-section text-fg-strong" />
      </div>
    ),
  },
);

export const shotBlock = createReactBlockSpec(
  {
    type: "shotBlock" as const,
    propSchema: {
      shotNumber: { default: "" },
      size: { default: "" },
      movement: { default: "" },
      durationSeconds: { default: "" },
      isDone: { default: false },
      /** Ids of project files, with commas between: a property holds one plain value. */
      projectFileIds: { default: "" },
    },
    content: "inline" as const,
  },
  {
    render: function Shot({ block, editor, contentRef }) {
      const { linkFootage } = React.useContext(BlockActionsContext);
      const set = (props: Record<string, string | boolean>) => editor.updateBlock(block, { props });
      const files = fileIdsOf(block.props.projectFileIds);
      return (
        <div className="w-full border-l-2 border-subtle pl-3">
          <div contentEditable={false} className="flex flex-wrap items-center gap-2 py-1">
            <span className="text-caption text-fg-muted">Shot</span>
            <Field label="Number" value={block.props.shotNumber} editable={editor.isEditable} onChange={(shotNumber) => set({ shotNumber })} className="w-20" />
            <Field label="Size" value={block.props.size} editable={editor.isEditable} onChange={(size) => set({ size })} className="w-24" />
            <Field label="Movement" value={block.props.movement} editable={editor.isEditable} onChange={(movement) => set({ movement })} />
            <Field label="Seconds" value={block.props.durationSeconds} editable={editor.isEditable} onChange={(durationSeconds) => set({ durationSeconds })} className="w-24" />
            <label className="inline-flex items-center gap-2 text-body-sm text-fg-secondary pointer-coarse:min-h-11">
              <Checkbox checked={block.props.isDone} disabled={!editor.isEditable} onCheckedChange={(next) => set({ isDone: next === true })} />
              Done
            </label>
            {editor.isEditable ? (
              <Button flat size="sm" variant="ghost" onClick={() => linkFootage(block.id)}>
                Link footage
              </Button>
            ) : null}
          </div>
          <div ref={contentRef} className="min-w-0" />
          {files.length > 0 ? (
            <ul contentEditable={false} aria-label="Footage of this shot">
              {files.map((id) => (
                <li key={id} className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <MediaCard reference={{ kind: "project_file", id }} />
                  </div>
                  {editor.isEditable ? (
                    <Button flat size="sm" variant="ghost" onClick={() => set({ projectFileIds: files.filter((other) => other !== id).join(",") })}>
                      Unlink
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      );
    },
  },
);

export const videoEmbedBlock = createReactBlockSpec(
  {
    type: "videoEmbed" as const,
    propSchema: {
      deliverableId: { default: "" },
      versionId: { default: "" },
      frame: { default: "" },
      title: { default: "" },
      versionLabel: { default: "" },
      url: { default: "" },
    },
    content: "none" as const,
  },
  {
    render: ({ block: { props } }) => (
      <CardBlock
        reference={props.deliverableId ? { kind: "deliverable", id: props.deliverableId, ...(props.versionId ? { versionId: props.versionId } : {}) } : null}
        title={props.title}
        url={props.url}
      />
    ),
  },
);

export const assetCardBlock = createReactBlockSpec(
  {
    type: "assetCard" as const,
    propSchema: { assetId: { default: "" }, kind: { default: "project_file" }, title: { default: "" }, url: { default: "" } },
    content: "none" as const,
  },
  {
    render: ({ block: { props } }) => (
      <CardBlock
        reference={props.assetId ? { kind: props.kind === "library_item" ? "library_item" : "project_file", id: props.assetId } : null}
        title={props.title}
        url={props.url}
      />
    ),
  },
);

export const taskReferenceBlock = createReactBlockSpec(
  {
    type: "taskReference" as const,
    propSchema: { taskId: { default: "" }, title: { default: "" }, status: { default: "" }, url: { default: "" } },
    content: "none" as const,
  },
  {
    render: ({ block: { props } }) => (
      <CardBlock reference={props.taskId ? { kind: "task", id: props.taskId } : null} title={props.title} url={props.url} />
    ),
  },
);
