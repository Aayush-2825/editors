/** A raw folder with all that is in it, to the disk. It goes on while the person moves between pages. */
import type { RawLinkDenial, RawManifestFile } from "@repo/shared";
import { api } from "./api-client";
import { diskName, diskPaths } from "./disk-paths";
import { RawLinkSource } from "./raw-links";
import { pause, steadily } from "./raw-retry";
import { CopyError, errorCopy } from "./reason-copy";
import { saveFiles } from "./save-files";

const AT_ONCE = 3;
/** Of one file, before it is given up. */
const TRIES = 3;
const TRY_AGAIN_MS = 1000;
/** Files whose renewed link was refused too, with none taken in between: then it is the storage. */
const REFUSALS = 3;
/** `Day 1 (2)` and so on, before the chosen folder is refused. */
const TOP_NAMES = 100;

/** `stopped` waits for the person: cancelled, or not asked for yet. */
export type DownloadState = "waiting" | "loading" | "done" | "failed" | "refused" | "stopped";

export interface DownloadRow {
  id: string;
  /** Below the folder, as it is on the disk. */
  path: string;
  state: DownloadState;
  /** Why it is not there. */
  note: string | null;
}

export interface DownloadSnapshot {
  /** Of the folder. */
  name: string;
  /** `files`: this browser writes no folders, so the person saves them one by one. */
  mode: "folder" | "files";
  isListing: boolean;
  /** False when the list could not be read, or was cancelled. */
  isListed: boolean;
  rows: readonly DownloadRow[];
  percent: number;
  /** Why everything stopped. */
  note: string | null;
}

export interface DownloadRequest {
  projectId: string;
  /** Null is everything there is. */
  folderId: string | null;
  name: string;
  /** Null where the browser has no picker. */
  into: FileSystemDirectoryHandle | null;
}

export const isUnderWay = ({ isListing, rows }: DownloadSnapshot) =>
  isListing || rows.some(({ state }) => state === "waiting" || state === "loading");

const DENIED: Record<RawLinkDenial, string> = {
  not_found: "It was deleted, or is no longer shared with you.",
  unavailable: "The original cannot be downloaded.",
};

/** Something that every other file would meet too. */
class Halt extends CopyError {}

const nameOf = (error: unknown) => (error instanceof DOMException || error instanceof Error ? error.name : "");

const NO_PERMISSION = "The browser may no longer write to that folder.";

function diskError(error: unknown): CopyError {
  const name = nameOf(error);
  if (name === "QuotaExceededError") return new Halt("There is no room left on this disk.");
  if (name === "NotAllowedError") return new Halt(NO_PERMISSION);
  // `getFileHandle` says it of a name.
  if (name === "TypeError") return new CopyError("The browser does not allow a file of this name.");
  return new CopyError("It could not be written to the disk.");
}

interface Entry {
  row: DownloadRow;
  parts: string[];
  sizeBytes: number;
  loaded: number;
}

interface Job extends DownloadRequest {
  links: RawLinkSource;
  /** Made with the first file, inside the folder that was chosen. */
  top: Promise<FileSystemDirectoryHandle> | null;
  /** See `REFUSALS`. */
  refusals: Set<string>;
}

/** One folder at a time, three of its files at a time. */
export class FolderDownload {
  private job: Job | null = null;
  private entries: Entry[] = [];
  /** A cancelled one is here until it has tidied up. */
  private readonly busy = new Set<Entry>();
  private isListing = false;
  private isListed = false;
  private note: string | null = null;
  /** Bytes, as of the last `emit`. */
  private arrived = 0;
  private total = 0;
  private abort = new AbortController();
  private snapshot: DownloadSnapshot | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Null when there is nothing to show. */
  readonly getSnapshot = () => this.snapshot;

  isActive() {
    return this.snapshot !== null && isUnderWay(this.snapshot);
  }

  /** What a new download would take away: files that could still be retried or resumed. Null when nothing. */
  leftover(): { name: string; /** Null while they are not known. */ files: number | null } | null {
    if (!this.job || this.isActive()) return null;
    const { name } = this.job;
    if (!this.isListed) return { name, files: null };
    const files = this.entries.filter(({ row }) => row.state === "failed" || row.state === "stopped").length;
    return files > 0 ? { name, files } : null;
  }

  start(request: DownloadRequest) {
    this.reset();
    const isNeeded = ({ row }: Entry) => row.state === "loading" || row.state === "waiting";
    const upcoming = () => (request.into ? this.entries.filter(isNeeded).map(({ row }) => row.id) : []);
    this.job = { ...request, links: new RawLinkSource(request.projectId, upcoming), top: null, refusals: new Set() };
    void this.list(this.job);
  }

  /** Keeps what has arrived. */
  cancel() {
    this.abort.abort();
    this.abort = new AbortController();
    this.isListing = false;
    for (const entry of this.entries) {
      if (entry.row.state === "waiting" || entry.row.state === "loading") this.set(entry, { state: "stopped" });
    }
    this.emit();
  }

  retryFailed() {
    void this.again("failed");
  }

  resume() {
    void this.again("stopped");
  }

  /** Without a folder to write to: one file, which may have been saved before, or the next one. */
  saveOne(id?: string) {
    const entry = this.entries.find(({ row }) =>
      id === undefined ? row.state === "stopped" : row.id === id && ["stopped", "failed", "done"].includes(row.state),
    );
    if (!entry) return;
    this.note = null;
    this.set(entry, { state: "waiting", note: null });
    this.pump();
  }

  /** Closes the tray, or another person or workspace: stops everything and forgets it. */
  reset() {
    this.cancel();
    this.job?.links.forget();
    this.job = null;
    this.entries = [];
    this.isListed = false;
    this.note = null;
    this.emit();
  }

  private async again(state: DownloadState) {
    const { job } = this;
    if (!job) return;
    const { signal } = this.abort;
    // In the click itself, for the browser may want to ask, and nothing begins before the answer.
    const isAllowed = await mayWrite(job.into);
    if (signal.aborted) return;
    if (!isAllowed) return this.halt(new Halt(NO_PERMISSION));
    if (!this.isListed) return this.isListing ? undefined : this.list(job);
    this.note = null;
    job.refusals.clear();
    for (const entry of this.entries) if (entry.row.state === state) this.set(entry, { state: "waiting", note: null });
    this.pump();
  }

  private halt(error: unknown, fallback?: string) {
    this.cancel();
    this.note = errorCopy(error, fallback);
    this.emit();
  }

  private async list(job: Job) {
    const { signal } = this.abort;
    this.isListing = true;
    this.note = null;
    this.emit();
    try {
      const files = await this.manifest(job, signal);
      if (signal.aborted) return;
      const paths = diskPaths(files);
      this.entries = files.map(({ id, sizeBytes }) => {
        const parts = paths.get(id)!;
        const row: DownloadRow = { id, path: parts.join("/"), state: job.into ? "waiting" : "stopped", note: null };
        return { row, parts, sizeBytes, loaded: 0 };
      });
      this.isListing = false;
      this.isListed = true;
      this.pump();
    } catch (error) {
      if (!signal.aborted) this.halt(error, "The list of files could not be read.");
    }
  }

  private async manifest({ projectId, folderId }: Job, signal: AbortSignal): Promise<RawManifestFile[]> {
    const files = new Map<string, RawManifestFile>();
    const read = new Set<string>();
    let cursor: string | undefined;
    do {
      const query = { ...(folderId === null ? {} : { folderId }), ...(cursor === undefined ? {} : { cursor }) };
      const page = await steadily(() => api.getRawManifest(projectId, query, signal), signal);
      for (const file of page.files) if (!files.has(file.id)) files.set(file.id, file);
      cursor = page.nextCursor ?? undefined;
      if (cursor !== undefined && read.has(cursor)) throw new Error("The pages of the manifest go round.");
      if (cursor !== undefined) read.add(cursor);
    } while (cursor !== undefined);
    return [...files.values()];
  }

  private pump() {
    const { job } = this;
    if (job) {
      const room = Math.max(0, AT_ONCE - this.busy.size);
      const next = this.entries.filter((entry) => entry.row.state === "waiting" && !this.busy.has(entry)).slice(0, room);
      for (const entry of next) {
        this.busy.add(entry);
        this.set(entry, { state: "loading" });
      }
      for (const entry of next) void this.run(job, entry);
    }
    this.emit();
    if (!this.isActive()) job?.links.forget();
  }

  private async run(job: Job, entry: Entry) {
    const { signal } = this.abort;
    try {
      const change = await this.fetchFile(job, entry, signal);
      if (!signal.aborted) this.set(entry, change);
    } catch (error) {
      // A cancelled try has said its last word.
      if (!signal.aborted) {
        if (error instanceof Halt) this.halt(error);
        else this.set(entry, { state: "failed", note: errorCopy(error, "It could not be downloaded.") });
      }
    } finally {
      this.busy.delete(entry);
      this.pump();
    }
  }

  private async fetchFile(job: Job, entry: Entry, signal: AbortSignal): Promise<Partial<DownloadRow>> {
    let refused: string | undefined;
    for (let attempt = 1; ; attempt += 1) {
      const link = await job.links.get(entry.row.id, signal, refused).catch((error: unknown) => {
        throw new Halt(errorCopy(error, "The download links could not be fetched."));
      });
      if ("denied" in link) return { state: "refused", note: DENIED[link.denied] };
      if (!job.into) {
        saveFiles([{ url: link.url, fileName: entry.parts.at(-1)! }]);
        return { state: "done" };
      }
      const outcome = await this.write(job, job.into, entry, link.url, signal);
      if (outcome === "done") return { state: "done" };
      signal.throwIfAborted();
      if (outcome === "refused" && refused !== undefined) {
        job.refusals.add(entry.row.id);
        if (job.refusals.size === REFUSALS) throw new Halt("Storage is refusing the downloads. Try again in a few minutes.");
      }
      if (outcome === "gone") throw new CopyError("Its original is no longer in storage.");
      if (attempt === TRIES) {
        if (outcome === "refused") throw new CopyError("Storage refused its download link.");
        // Every other file would fail too, and nothing is wrong with them.
        if (!navigator.onLine) throw new Halt("You are offline.");
        throw new CopyError(outcome === "partial" ? "It did not arrive whole." : "The connection was lost.");
      }
      if (outcome === "refused") refused = link.url;
      else await pause(TRY_AGAIN_MS * attempt, signal);
    }
  }

  /** `refused` asks for another link, `lost` and `partial` for another try. A disk that fails is thrown. */
  private async write(
    job: Job,
    into: FileSystemDirectoryHandle,
    entry: Entry,
    url: string,
    signal: AbortSignal,
  ): Promise<"done" | "refused" | "gone" | "lost" | "partial"> {
    this.progress(entry, 0);
    const response = await fetch(url, { signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" }).catch(() => null);
    if (!response) return "lost";
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => undefined);
      if (response.status === 404) return "gone";
      return [400, 401, 403].includes(response.status) ? "refused" : "lost";
    }

    job.links.worked(entry.row.id);
    job.refusals.clear();

    const reader = response.body.getReader();
    const name = entry.parts.at(-1)!;
    /** Where the file was made, once it was. */
    let place: FileSystemDirectoryHandle | undefined;
    let file: FileSystemWritableFileStream | undefined;
    let isWhole = false;
    let top: Promise<FileSystemDirectoryHandle> | undefined;
    let received = 0;
    try {
      top = job.top ??= makeTop(into, job.name).catch((error: unknown) => {
        job.top = null;
        throw error;
      });
      let folder = await top;
      for (const part of entry.parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part, { create: true });
      const handle = await folder.getFileHandle(name, { create: true });
      place = folder;
      file = await handle.createWritable();
      for (;;) {
        const chunk = await reader.read().catch(() => null);
        if (chunk === null) return "lost";
        if (chunk.done) break;
        await file.write(chunk.value);
        received += chunk.value.byteLength;
        this.progress(entry, received);
      }
      if (received !== entry.sizeBytes) return "partial";
      signal.throwIfAborted();
      await file.close();
      isWhole = true;
      return "done";
    } catch (error) {
      if (signal.aborted) return "lost";
      if (nameOf(error) === "NotFoundError" && top && (await isMissing(into, top))) {
        // Another file may have made a new one meanwhile.
        if (job.top === top) job.top = null;
        throw new CopyError("The folder on your disk was moved or deleted. Try again to make a new one.");
      }
      throw error instanceof CopyError ? error : diskError(error);
    } finally {
      if (!isWhole) {
        void reader.cancel().catch(() => undefined);
        // Half a clip looks like a whole one. The name is this file's alone, so nothing else goes.
        await file?.abort().catch(() => undefined);
        await place?.removeEntry(name).catch(() => undefined);
        this.progress(entry, 0);
      }
    }
  }

  private set(entry: Entry, change: Partial<DownloadRow>) {
    entry.row = { ...entry.row, ...change };
  }

  /** Of every chunk, so it looks only at what is being loaded. */
  private progress(entry: Entry, loaded: number) {
    entry.loaded = loaded;
    if (this.snapshot && this.percent() !== this.snapshot.percent) this.emit();
  }

  private percent() {
    let loaded = this.arrived;
    for (const { row, loaded: part, sizeBytes } of this.busy) if (row.state === "loading") loaded += Math.min(part, sizeBytes);
    return this.total === 0 ? 0 : Math.min(100, Math.floor((loaded / this.total) * 100));
  }

  private emit() {
    const { job, isListing, isListed, note } = this;
    [this.arrived, this.total] = [0, 0];
    for (const { row, sizeBytes } of this.entries) {
      if (row.state !== "refused") this.total += sizeBytes;
      if (row.state === "done") this.arrived += sizeBytes;
    }
    this.snapshot = job && {
      name: job.name,
      mode: job.into ? "folder" : "files",
      isListing,
      isListed,
      rows: this.entries.map(({ row }) => row),
      percent: this.percent(),
      note,
    };
    this.listeners.forEach((listener) => listener());
  }
}

/** Asks, where the browser can. When it cannot say, the next write will. */
async function mayWrite(into: FileSystemDirectoryHandle | null): Promise<boolean> {
  const asking = into as { requestPermission?: (options: { mode: "readwrite" }) => Promise<PermissionState> } | null;
  const answer = await asking?.requestPermission?.({ mode: "readwrite" }).catch(() => undefined);
  return answer === undefined || answer === "granted";
}

/** Whether the folder of this download is gone, and not just one file in it. */
const isMissing = async (into: FileSystemDirectoryHandle, top: Promise<FileSystemDirectoryHandle>) =>
  top.then(({ name }) => into.getDirectoryHandle(name)).then(
    () => false,
    () => true,
  );

/** A new folder in the chosen one, so that nothing that is there already is written over. */
async function makeTop(into: FileSystemDirectoryHandle, wanted: string): Promise<FileSystemDirectoryHandle> {
  const name = diskName(wanted);
  for (let count = 1; count <= TOP_NAMES; count += 1) {
    const own = count === 1 ? name : `${name} (${count})`;
    try {
      await into.getDirectoryHandle(own);
    } catch (error) {
      if (nameOf(error) === "NotFoundError") return into.getDirectoryHandle(own, { create: true });
      // A file of that name.
      if (nameOf(error) !== "TypeMismatchError") throw error;
    }
  }
  throw new Halt(`The folder you chose has too many called ${name}.`);
}
