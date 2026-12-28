"use client";

/**
 * What of the project can be put on the canvas. Each row is pressed to add it, or dragged to
 * its place. Only ids leave here: the card asks the resolver what it may show.
 */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { eachScriptBlock } from "@repo/shared";
import { blockLabel } from "@/components/scripts/script-notes";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { boardApi } from "@/lib/storyboard-api";
import { fetchAll } from "@/lib/use-cursor-list";
import { DRAG_TYPE, type CardSpec } from "./cards";

const SOURCES = ["Cuts", "Raw", "Scripts", "Storyboards", "Tasks", "Comments"] as const;
type Source = (typeof SOURCES)[number];

interface Row {
  id: string;
  title: string;
  /** Absent: the row only opens. */
  spec?: CardSpec;
  /** What is inside it: a folder, a script's blocks, a board's frames, a cut's comments. */
  opens?: string;
}

async function rowsOf(source: Source, projectId: string, inside: string | null): Promise<Row[]> {
  const videos = async () => (await fetchAll((page) => api.listProjectVideos(projectId, undefined, page), (page) => page.assets)).items;
  switch (source) {
    case "Cuts":
      return (await videos()).map(({ id, title }) => ({ id, title, spec: { kind: "deliverable", ref: { id } } }));
    case "Raw": {
      let cursor: string | undefined;
      const rows: Row[] = [];
      do {
        const page = await api.listRaw(projectId, { ...(inside ? { folderId: inside } : {}), ...(cursor ? { cursor } : {}) });
        rows.push(...(page.folders ?? []).map(({ id, name }) => ({ id, title: name, opens: id })));
        rows.push(...page.files.map(({ id, name }): Row => ({ id, title: name, spec: { kind: "project_file", ref: { id } } })));
        cursor = page.nextCursor ?? undefined;
      } while (cursor && rows.length < 500);
      return rows;
    }
    case "Scripts": {
      if (!inside) {
        const { scripts } = await api.listScripts(undefined, { projectId, archived: "false", limit: 100 });
        return scripts.map(({ id, title }) => ({ id, title, spec: { kind: "script", ref: { id } }, opens: id }));
      }
      // Its shots are the blocks of its newest saved version.
      const [latest] = (await api.listScriptVersions(inside, { limit: 1 })).versions;
      if (!latest) return [];
      return [...eachScriptBlock((await api.getScriptVersion(latest.id)).version.content ?? [])].map((block) => ({
        id: block.id,
        title: blockLabel(block),
        spec: { kind: "script_block", ref: { id: inside, blockId: block.id } },
      }));
    }
    case "Storyboards": {
      if (!inside) return (await boardApi.list(projectId, false, { limit: 100 })).storyboards.map(({ id, title }) => ({ id, title, opens: id }));
      return (await boardApi.frames(inside)).frames.map(({ id, shotNumber, caption }) => ({
        id,
        title: `Frame ${shotNumber}${caption ? `: ${caption}` : ""}`,
        spec: { kind: "storyboard_frame", ref: { id } },
      }));
    }
    case "Tasks":
      return (await api.listTasks({ projectId, limit: 100 })).tasks.map(({ id, title }) => ({ id, title, spec: { kind: "task", ref: { id } } }));
    case "Comments": {
      if (!inside) return (await videos()).filter((video) => video.versions.length > 0).map(({ id, title, versions }) => ({ id, title, opens: versions[0]!.id }));
      const { comments } = await api.listVideoComments(inside, { limit: 100 });
      return comments.map((note) => {
        const { id, body, authorDisplayName } = note as { id: string; body: string; authorDisplayName: string };
        return { id, title: `${authorDisplayName}: ${body}`, spec: { kind: "comment", ref: { id } } };
      });
    }
  }
}

export interface AddPanelProps {
  projectId: string;
  /** Why nothing more can be added. */
  full?: string;
  onAdd: (spec: CardSpec) => void;
}

export function AddPanel({ projectId, full, onAdd }: AddPanelProps) {
  const [source, setSource] = React.useState<Source>("Cuts");
  const [inside, setInside] = React.useState<{ id: string; title: string } | null>(null);
  const [search, setSearch] = React.useState("");
  const rows = useQuery({
    queryKey: ["canvas-add", projectId, source, inside?.id ?? null],
    queryFn: () => rowsOf(source, projectId, inside?.id ?? null),
    retry: false,
  });
  const found = rows.data?.filter((row) => row.title.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label="Where from" className="flex flex-wrap gap-1">
        {SOURCES.map((name) => (
          <Button
            key={name}
            flat
            size="sm"
            variant={source === name ? "secondary" : "ghost"}
            aria-pressed={source === name}
            className="min-h-11"
            onClick={() => {
              setSource(name);
              setInside(null);
              setSearch("");
            }}
          >
            {name}
          </Button>
        ))}
      </div>
      <Input type="search" aria-label={`Search ${source.toLowerCase()}`} placeholder="Search" value={search} onChange={(event) => setSearch(event.target.value)} />
      {inside ? (
        <Button flat size="sm" variant="ghost" className="min-h-11 self-start" onClick={() => setInside(null)}>
          {`Back from ${inside.title}`}
        </Button>
      ) : null}
      {full ? <p className="text-body-sm text-status-attention-fg">{full}</p> : null}
      {rows.error ? (
        <ErrorState flat message={errorCopy(rows.error, "Could not load the list.")} onRetry={() => void rows.refetch()} />
      ) : !found ? (
        <SkeletonRows />
      ) : found.length === 0 ? (
        <p className="text-body-sm text-fg-muted">Nothing here.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-subtle">
          {found.map((row) => (
            <li
              key={row.id}
              draggable={Boolean(row.spec) && !full}
              onDragStart={(event) => row.spec && event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(row.spec))}
              className="flex min-h-11 items-center justify-between gap-2"
            >
              <span className="line-clamp-2 min-w-0 break-words text-body-sm text-fg-primary">{row.title}</span>
              <span className="flex shrink-0 gap-1">
                {row.opens ? (
                  <Button flat size="sm" variant="ghost" className="min-h-11 min-w-11" aria-label={`Open ${row.title}`} onClick={() => setInside({ id: row.opens!, title: row.title })}>
                    Open
                  </Button>
                ) : null}
                {row.spec ? (
                  <Button flat size="sm" variant="ghost" className="min-h-11 min-w-11" aria-label={`Add ${row.title}`} inert={Boolean(full)} onClick={() => onAdd(row.spec!)}>
                    Add
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
