"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { plural } from "@/lib/hierarchy";
import { isUnderWay, type DownloadRow, type DownloadSnapshot, type DownloadState, type FolderDownload } from "@/lib/raw-download";

/** Rows shown at once; a folder may have thousands of files. */
const SHOWN = 100;
const ORDER: Record<DownloadState, number> = { failed: 0, loading: 1, waiting: 2, stopped: 2, refused: 3, done: 4 };
const STATE_TEXT: Record<DownloadState, string> = {
  waiting: "Waiting",
  loading: "Downloading",
  done: "Downloaded",
  failed: "Not downloaded",
  refused: "Left out",
  stopped: "Not downloaded",
};

const NO_PICKER = "This browser cannot save a whole folder. Save the files one by one, or use Chrome or Edge on a computer.";

/** The folder on its way to the disk. Nothing when there is none. */
export function DownloadTray({ download }: { download: FolderDownload }) {
  const snapshot = React.useSyncExternalStore(download.subscribe, download.getSnapshot, download.getSnapshot);
  return snapshot ? <Tray download={download} snapshot={snapshot} /> : null;
}

function Tray({ download, snapshot }: { download: FolderDownload; snapshot: DownloadSnapshot }) {
  const { name, mode, isListing, isListed, rows, percent, note } = snapshot;
  const isOneByOne = mode === "files";
  // One by one, the list is where the buttons are.
  const [isShown, setShown] = React.useState(isOneByOne);
  const listId = React.useId();
  const tray = React.useRef<HTMLElement>(null);

  const count = (...states: DownloadState[]) => rows.filter((row) => states.includes(row.state)).length;
  const isBusy = isUnderWay(snapshot);
  const [done, failed, refused, stopped] = [count("done"), count("failed"), count("refused"), count("stopped")];
  const wanted = rows.length - refused;
  const outcome = [
    `${done} downloaded`,
    ...(failed > 0 ? [`${failed} failed`] : []),
    ...(refused > 0 ? [`${refused} left out`] : []),
  ].join(", ");
  const remains = stopped > 0 || (!isListed && !isListing);
  const summary = isListing
    ? `Listing the files of ${name}…`
    : !isListed
      ? `${name} was not downloaded`
      : rows.length === 0
        ? `${name} has no files to download.`
        : isOneByOne
          ? `${done} of ${wanted} saved`
          : isBusy
            ? `Downloading ${name}: ${Math.min(done + failed + 1, wanted)} of ${wanted}`
            : remains
              ? `Stopped: ${done} of ${wanted} downloaded`
              : outcome;
  /** For a button that goes away once pressed: the keyboard stays in the tray. */
  const leaving = (act: () => void) => () => {
    tray.current?.focus();
    act();
  };
  const sorted = isShown ? rows.toSorted((a, b) => ORDER[a.state] - ORDER[b.state]) : [];

  return (
    <section ref={tray} tabIndex={-1} aria-label="Downloads" className="border-t border-subtle px-gutter py-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <p className="min-w-0 truncate text-body-sm font-semibold text-fg-strong tabular-nums">{summary}</p>
        {isBusy && !isListing && !isOneByOne ? (
          <span
            role="progressbar"
            aria-label={`Downloading ${name}`}
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            className="text-body-sm text-fg-secondary tabular-nums"
          >
            {`${percent}%`}
          </span>
        ) : null}
        {(isBusy || stopped > 0) && failed > 0 && !isOneByOne ? <p className="text-body-sm text-status-urgent-fg">{`${failed} failed`}</p> : null}
        {/* Said once, when everything is over, and not at every file. */}
        <span role="status" className="sr-only">
          {isListed && !isBusy && !remains && rows.length > 0 && !isOneByOne ? `Download finished: ${outcome}.` : ""}
        </span>
        <div className="flex flex-wrap items-center gap-1">
          {rows.length > 0 ? (
            <Button
              flat
              size="sm"
              variant="ghost"
              aria-expanded={isShown}
              aria-controls={isShown ? listId : undefined}
              onClick={() => setShown(!isShown)}
            >
              {isShown ? "Hide files" : "Show files"}
            </Button>
          ) : null}
          {isOneByOne && stopped > 0 ? (
            <Button flat size="sm" variant="secondary" onClick={stopped === 1 ? leaving(() => download.saveOne()) : () => download.saveOne()}>
              Save next file
            </Button>
          ) : null}
          {!isOneByOne && failed > 0 ? (
            <Button flat size="sm" variant="ghost" onClick={leaving(() => download.retryFailed())}>
              Retry failed files
            </Button>
          ) : null}
          {remains && (!isOneByOne || !isListed) ? (
            <Button flat size="sm" variant="ghost" onClick={leaving(() => download.resume())}>
              Resume remaining
            </Button>
          ) : null}
          {isBusy && (isListing || !isOneByOne) ? (
            <Button flat size="sm" variant="ghost" onClick={leaving(() => download.cancel())}>
              Cancel
            </Button>
          ) : (
            <Button flat size="sm" variant="ghost" onClick={() => download.reset()}>
              Close
            </Button>
          )}
        </div>
      </div>
      {note ? (
        <p role="alert" className="py-1 text-body-sm text-status-urgent-fg">
          {note}
        </p>
      ) : null}
      {isOneByOne && rows.length > 0 ? <p className="py-1 text-body-sm text-fg-secondary">{NO_PICKER}</p> : null}
      {isShown && rows.length > 0 ? (
        <div id={listId} className="max-h-64 overflow-y-auto pb-2">
          <ul aria-label="Files to download" className="divide-y divide-subtle">
            {sorted.slice(0, SHOWN).map((row) => (
              <TrayRow key={row.id} row={row} onSave={isOneByOne ? leaving(() => download.saveOne(row.id)) : undefined} />
            ))}
          </ul>
          {rows.length > SHOWN ? (
            <p className="py-1 text-caption text-fg-muted">{`And ${plural(rows.length - SHOWN, "more file")}.`}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** With `onSave`, the person saves each file themselves. */
function TrayRow({ row: { path, state, note }, onSave }: { row: DownloadRow; onSave?: () => void }) {
  const isOpen = state === "stopped" || state === "failed";
  return (
    <li className="flex min-h-row-flat items-center gap-x-4 text-body-sm">
      <div className="min-w-0 flex-1 py-1">
        <p className="truncate text-fg-primary">{path}</p>
        {note ? <p className={state === "failed" ? "text-caption text-status-urgent-fg" : "text-caption text-fg-muted"}>{note}</p> : null}
      </div>
      {onSave && isOpen ? null : (
        <span className={state === "failed" ? "shrink-0 text-status-urgent-fg" : "shrink-0 text-fg-secondary"}>
          {onSave && state === "done" ? "Saved" : STATE_TEXT[state]}
        </span>
      )}
      {onSave && (isOpen || state === "done") ? (
        // The browser does not say whether it kept the file.
        <Button flat size="sm" variant="ghost" aria-label={state === "done" ? `Save ${path} again` : `Save ${path}`} onClick={onSave}>
          {state === "done" ? "Save again" : "Save"}
        </Button>
      ) : null}
    </li>
  );
}
