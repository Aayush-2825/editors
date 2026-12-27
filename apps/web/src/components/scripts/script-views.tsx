"use client";

/** Other views of the same blocks (§12.2): running time, two columns and the shot list. */
import * as React from "react";
import { eachScriptBlock, type ScriptBlock } from "@repo/shared";
import { ScriptBlocks } from "@/components/review/script-document";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InlineSelect } from "@/components/ui/inline-select";
import { saveFiles } from "@/lib/save-files";
import { clock, isHook, runningTime, shotCsv, shotList } from "@/lib/script-doc";
import { MediaCard } from "./media-card";
import { useResolve } from "./references";

/** The card of a block that points somewhere; a block of another kind shows nothing. */
export function cardOf(block: ScriptBlock): React.ReactNode {
  const id = (name: string) => String(block.props[name] ?? "");
  if (block.type === "videoEmbed" && id("deliverableId")) {
    return <MediaCard reference={{ kind: "deliverable", id: id("deliverableId"), ...(id("versionId") ? { versionId: id("versionId") } : {}) }} />;
  }
  if (block.type === "assetCard" && id("assetId")) {
    return <MediaCard reference={{ kind: id("kind") === "library_item" ? "library_item" : "project_file", id: id("assetId") }} />;
  }
  if (block.type === "taskReference" && id("taskId")) return <MediaCard reference={{ kind: "task", id: id("taskId") }} />;
  return null;
}

export function RunningTimeLine({ blocks, target }: { blocks: readonly ScriptBlock[]; target: number | null }) {
  const { total } = runningTime(blocks);
  const hooks = [...eachScriptBlock(blocks)].filter(isHook).length;
  return (
    <p className="text-body-sm text-fg-secondary">
      <span className="sr-only">Running time: </span>
      {total === null ? "No estimate" : target ? `${clock(total)} of ${clock(target)}` : clock(total)}
      {total !== null && target !== null && total > target ? <span className="text-status-attention-fg"> · Over the target</span> : null}
      {hooks > 1 ? <span className="text-fg-muted">{` · ${hooks} hook variants, one counted`}</span> : null}
    </p>
  );
}

const SEEN = new Set(["shotBlock", "videoEmbed", "assetCard", "taskReference"]);
const BOTH = new Set(["scriptSection", "sceneBlock", "heading", "divider"]);

/** What one sees at the left, what one hears at the right. Edited in Document. */
export function TwoColumns({ blocks }: { blocks: readonly ScriptBlock[] }) {
  const rows: Array<{ head: ScriptBlock } | { seen: ScriptBlock[]; heard: ScriptBlock[] }> = [];
  for (const block of eachScriptBlock(blocks)) {
    const flat = { ...block, children: [] };
    if (BOTH.has(block.type)) {
      rows.push({ head: flat });
      continue;
    }
    let last = rows.at(-1);
    // A picture after words starts the next pair.
    if (!last || "head" in last || (SEEN.has(block.type) && last.heard.length > 0)) rows.push((last = { seen: [], heard: [] }));
    (SEEN.has(block.type) ? last.seen : last.heard).push(flat);
  }
  return (
    <div className="flex flex-col">
      <div aria-hidden="true" className="grid grid-cols-2 gap-4 border-b border-subtle pb-1 text-caption text-fg-muted">
        <span>Picture</span>
        <span>Sound</span>
      </div>
      {rows.map((row, at) =>
        "head" in row ? (
          <ScriptBlocks key={at} blocks={[row.head]} renderCard={cardOf} />
        ) : (
          <div key={at} className="grid grid-cols-1 gap-4 border-b border-subtle py-2 sm:grid-cols-2">
            <section aria-label="Picture">
              <ScriptBlocks blocks={row.seen} renderCard={cardOf} />
            </section>
            <section aria-label="Sound">
              <ScriptBlocks blocks={row.heard} renderCard={cardOf} />
            </section>
          </div>
        ),
      )}
    </div>
  );
}

export function ShotList({
  blocks,
  title,
  editable,
  onDone,
  onLink,
}: {
  blocks: readonly ScriptBlock[];
  title: string;
  editable: boolean;
  onDone: (blockId: string, isDone: boolean) => void;
  onLink?: (blockId: string) => void;
}) {
  const resolve = useResolve();
  const [location, setLocation] = React.useState("");
  const all = shotList(blocks);
  const locations = [...new Set(all.map((shot) => shot.location).filter(Boolean))];
  const shots = all.filter((shot) => !location || shot.location === location);
  // A file that is gone, or not this person's to see, covers nothing.
  const footage = (ids: readonly string[]) => ids.filter((id) => resolve({ kind: "project_file", id })?.available !== false).length;
  const bare = all.filter((shot) => footage(shot.projectFileIds) === 0);

  if (all.length === 0) return <p className="py-4 text-body-sm text-fg-muted">No shots yet. Type /shot in the document.</p>;

  const csv = () => {
    const url = URL.createObjectURL(new Blob(["﻿", shotCsv(shots)], { type: "text/csv;charset=utf-8" }));
    saveFiles([{ url, fileName: `${title.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "script"} shots.csv` }]);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="text-body-sm text-fg-strong">
          {bare.length === 0 ? "Every shot has footage." : `No footage yet: shot ${bare.map((shot) => shot.number).join(", ")}.`}
        </p>
        <div className="ml-auto flex items-center gap-2">
          {locations.length > 0 ? (
            <InlineSelect
              field
              label="Location"
              value={location}
              onChange={setLocation}
              options={[{ value: "", label: "All locations" }, ...locations.map((value) => ({ value, label: value }))]}
            />
          ) : null}
          <Button flat size="sm" onClick={csv}>
            Export CSV
          </Button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-body-sm">
          <thead className="text-caption text-fg-muted">
            <tr className="border-b border-subtle">
              {["Done", "Shot", "Size", "Location", "Description", "Seconds", "Footage"].map((head) => (
                <th key={head} scope="col" className="px-2 py-1 font-normal">
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shots.map((shot) => {
              const count = footage(shot.projectFileIds);
              return (
                <tr key={shot.id} className="border-b border-subtle">
                  <td className="px-2 py-2">
                    <span className="inline-flex size-4 items-center justify-center pointer-coarse:size-11">
                      <Checkbox
                        aria-label={`Shot ${shot.number} is done`}
                        checked={shot.isDone}
                        disabled={!editable}
                        onCheckedChange={(next) => onDone(shot.id, next === true)}
                      />
                    </span>
                  </td>
                  <td className="px-2 tabular-nums">{shot.number}</td>
                  <td className="px-2">{[shot.size, shot.movement].filter(Boolean).join(", ")}</td>
                  <td className="px-2">{shot.location}</td>
                  <td className="min-w-48 px-2 text-fg-primary">{shot.description}</td>
                  <td className="px-2 tabular-nums">{shot.durationSeconds}</td>
                  <td className="px-2">
                    <span className="flex items-center gap-2">
                      <span className={count === 0 ? "text-status-attention-fg" : undefined}>
                        {count === 0 ? "None" : count === 1 ? "1 file" : `${count} files`}
                      </span>
                      {editable && onLink ? (
                        <Button flat size="sm" variant="ghost" onClick={() => onLink(shot.id)}>
                          Link footage
                        </Button>
                      ) : null}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
