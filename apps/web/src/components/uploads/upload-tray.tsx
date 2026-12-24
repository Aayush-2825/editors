"use client";

import * as React from "react";
import { DuplicateDialog } from "@/components/video/duplicate-dialog";
import { Button } from "@/components/ui/button";
import { isOpen, type UploadQueue, type UploadRow } from "@/lib/upload-queue";
import { DownloadTray } from "./download-tray";
import { useFolderDownload, useUploadQueue } from "./uploads-provider";

/** Rows shown at once; a drop may have 2,000 files. */
const SHOWN = 100;
const ORDER: Record<UploadRow["state"], number> = { failed: 0, uploading: 1, waiting: 2, done: 3, cancelled: 4 };

const STATE_TEXT = { waiting: "Waiting", done: "Uploaded", failed: "Not uploaded", cancelled: "Cancelled" };

/** What is being uploaded or downloaded, at the bottom of every page of the workspace. Nothing when there is nothing. */
export function UploadTray() {
  const queue = useUploadQueue();
  const download = useFolderDownload();
  return (
    <div className="sticky bottom-14 z-20 mt-auto bg-canvas lg:bottom-0">
      {download ? <DownloadTray download={download} /> : null}
      {queue ? <Tray queue={queue} /> : null}
    </div>
  );
}

function Tray({ queue }: { queue: UploadQueue }) {
  const { rows, notes, duplicate } = React.useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  const [isShown, setShown] = React.useState(false);
  const listId = React.useId();
  const toggle = React.useRef<HTMLButtonElement>(null);
  if (rows.length === 0) return null;

  const count = (state: UploadRow["state"]) => rows.filter((row) => row.state === state).length;
  const open = rows.filter(isOpen).length;
  const failed = count("failed");
  const wanted = rows.length - count("cancelled");
  const over = wanted - open;
  const outcome = [
    `${count("done")} uploaded`,
    ...(failed > 0 ? [`${failed} failed`] : []),
    ...(count("cancelled") > 0 ? [`${count("cancelled")} cancelled`] : []),
  ].join(", ");
  const summary = open > 0 ? `Uploading ${Math.min(over + 1, wanted)} of ${wanted}` : outcome;
  /** For a button that goes away once pressed: the keyboard stays in the tray. */
  const leaving = (act: () => void) => () => {
    toggle.current?.focus();
    act();
  };
  const sorted = [...rows].sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.id - b.id);

  return (
    <section aria-label="Uploads" className="border-t border-subtle px-gutter py-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <p className="text-body-sm font-semibold text-fg-strong tabular-nums">{summary}</p>
        {open > 0 && failed > 0 ? <p className="text-body-sm text-status-urgent-fg">{`${failed} failed`}</p> : null}
        {/* Said once, when everything is over, and not at every file. */}
        <span role="status" className="sr-only">
          {open === 0 ? `Uploads finished: ${outcome}.` : ""}
        </span>
        <div className="flex items-center gap-1">
          <Button
            ref={toggle}
            flat
            size="sm"
            variant="ghost"
            aria-expanded={isShown}
            aria-controls={isShown ? listId : undefined}
            onClick={() => setShown(!isShown)}
          >
            {isShown ? "Hide files" : "Show files"}
          </Button>
          {rows.some((row) => row.state === "failed" && row.canRetry) ? (
            <Button flat size="sm" variant="ghost" onClick={leaving(() => queue.retry())}>
              Retry failed
            </Button>
          ) : null}
          {open > 0 ? (
            <Button flat size="sm" variant="ghost" onClick={() => queue.cancel()}>
              Cancel all
            </Button>
          ) : (
            <Button flat size="sm" variant="ghost" onClick={() => queue.close()}>
              Close
            </Button>
          )}
        </div>
      </div>
      {isShown ? (
        <div id={listId} className="max-h-64 overflow-y-auto pb-2">
          {notes.map((note, index) => (
            <p key={index} className="py-1 text-body-sm text-fg-secondary">
              {note}
            </p>
          ))}
          <ul aria-label="Files" className="divide-y divide-subtle">
            {sorted.slice(0, SHOWN).map((row) => (
              <TrayRow
                key={row.id}
                row={row}
                onCancel={leaving(() => queue.cancel(row.id))}
                onRetry={leaving(() => queue.retry(row.id))}
              />
            ))}
          </ul>
          {rows.length > SHOWN ? (
            <p className="py-1 text-caption text-fg-muted">{`And ${(rows.length - SHOWN).toLocaleString("en")} more.`}</p>
          ) : null}
        </div>
      ) : null}
      <DuplicateDialog pending={duplicate} />
    </section>
  );
}

function TrayRow({ row, onCancel, onRetry }: { row: UploadRow; onCancel: () => void; onRetry: () => void }) {
  const { name, place, state, percent, note } = row;
  return (
    <li className="flex min-h-row-flat items-center gap-x-4 text-body-sm">
      <div className="min-w-0 flex-1 py-1">
        <p className="truncate text-fg-primary">{name}</p>
        <p className="flex gap-x-3 text-caption text-fg-muted">
          <span className="truncate">{place}</span>
          {note ? <span className={state === "failed" ? "shrink-0 text-status-urgent-fg" : "shrink-0"}>{note}</span> : null}
        </p>
      </div>
      {state === "uploading" ? (
        <span
          role="progressbar"
          aria-label={`Uploading ${name}`}
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="shrink-0 text-fg-secondary tabular-nums"
        >
          {`${percent}%`}
        </span>
      ) : (
        <span className={state === "failed" ? "shrink-0 text-status-urgent-fg" : "shrink-0 text-fg-secondary"}>
          {STATE_TEXT[state]}
        </span>
      )}
      <span className="flex w-20 shrink-0 justify-end">
        {isOpen(row) ? (
          <Button flat size="sm" variant="ghost" aria-label={`Cancel ${name}`} onClick={onCancel}>
            Cancel
          </Button>
        ) : state === "failed" && row.canRetry ? (
          <Button flat size="sm" variant="ghost" aria-label={`Retry ${name}`} onClick={onRetry}>
            Retry
          </Button>
        ) : null}
      </span>
    </li>
  );
}
