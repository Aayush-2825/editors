/** The uploads of one tab: they go on while the person moves between pages. */
import { MAX_VIDEO_UPLOAD_BYTES, type DuplicateSuggestion } from "@repo/shared";
import { errorCopy } from "./reason-copy";
import { uploadFile, type DuplicateChoice, type UploadTarget } from "./video-upload";

const AT_ONCE = 3;

export type UploadState = "waiting" | "uploading" | "done" | "failed" | "cancelled";

export interface UploadRow {
  id: number;
  name: string;
  /** Where it goes, in words. */
  place: string;
  state: UploadState;
  percent: number;
  /** Why it failed, or what else there is to know. */
  note: string | null;
  canRetry: boolean;
}

export interface UploadJob {
  file: File;
  place: string;
  /** Asked for when its turn comes; a rejection fails this file alone. */
  target: () => UploadTarget | Promise<UploadTarget>;
}

export interface PendingDuplicate {
  suggestion: DuplicateSuggestion;
  choose: (choice: DuplicateChoice) => void;
}

export interface UploadSnapshot {
  rows: readonly UploadRow[];
  /** About a whole drop. */
  notes: readonly string[];
  /** The question to answer first. */
  duplicate: PendingDuplicate | null;
}

const EMPTY: UploadSnapshot = { rows: [], notes: [], duplicate: null };

export const isOpen = ({ state }: UploadRow) => state === "waiting" || state === "uploading";

/** Files the server would refuse for their size alone. */
function unfit(file: File): string | null {
  if (file.size === 0) return "This file is empty.";
  if (file.size > MAX_VIDEO_UPLOAD_BYTES) return "This file is too large.";
  return null;
}

interface Entry extends UploadJob {
  row: UploadRow;
  abort: AbortController;
}

/** Three files at a time, in order. */
export class UploadQueue {
  private entries: Entry[] = [];
  private notes: string[] = [];
  private questions: PendingDuplicate[] = [];
  private snapshot = EMPTY;
  private nextId = 1;
  private readonly listeners = new Set<() => void>();

  /** `onUploaded` hears of every file that arrived. */
  constructor(private readonly onUploaded: (target: UploadTarget) => void = () => {}) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  readonly getSnapshot = () => this.snapshot;

  add(jobs: readonly UploadJob[], notes: readonly string[] = []) {
    // What is over makes room for the new ones; what failed can still be tried again.
    if (!this.entries.some(({ row }) => isOpen(row))) this.dropFinished();
    this.notes.push(...notes);
    for (const job of jobs) {
      const problem = unfit(job.file);
      this.entries.push({
        ...job,
        abort: new AbortController(),
        row: {
          id: this.nextId++,
          name: job.file.name,
          place: job.place,
          state: problem ? "failed" : "waiting",
          percent: 0,
          note: problem,
          canRetry: problem === null,
        },
      });
    }
    this.pump();
  }

  /** One file, or every one that failed. */
  retry(id?: number) {
    for (const entry of this.entries) {
      if (!entry.row.canRetry || entry.row.state !== "failed" || (id !== undefined && entry.row.id !== id)) continue;
      entry.abort = new AbortController();
      entry.row = { ...entry.row, state: "waiting", percent: 0, note: null };
    }
    this.pump();
  }

  /** One file, or everything that is not over. */
  cancel(id?: number) {
    for (const entry of this.entries) {
      if (!isOpen(entry.row) || (id !== undefined && entry.row.id !== id)) continue;
      entry.abort.abort();
      entry.row = { ...entry.row, state: "cancelled" };
    }
    this.pump();
  }

  /** Empties a tray in which nothing is open. */
  close() {
    this.entries = this.entries.filter(({ row }) => isOpen(row));
    this.notes = [];
    this.emit();
  }

  /** Another person or workspace: stops everything and forgets it. */
  reset() {
    for (const { abort } of this.entries) abort.abort();
    this.entries = [];
    this.notes = [];
    this.questions = [];
    this.emit();
  }

  private dropFinished() {
    this.entries = this.entries.filter(({ row }) => row.state === "failed");
    this.notes = [];
  }

  private pump() {
    const running = this.entries.filter(({ row }) => row.state === "uploading").length;
    const next = this.entries.filter(({ row }) => row.state === "waiting").slice(0, Math.max(0, AT_ONCE - running));
    for (const entry of next) {
      entry.row = { ...entry.row, state: "uploading" };
      void this.run(entry);
    }
    this.emit();
  }

  private async run(entry: Entry) {
    const { signal } = entry.abort;
    /** Only while this try still stands: a cancelled one has said its last word. */
    const update = (change: Partial<UploadRow>) => {
      if (signal.aborted) return;
      entry.row = { ...entry.row, ...change };
      this.emit();
    };
    try {
      const target = await entry.target();
      const result = await uploadFile({
        file: entry.file,
        target,
        signal,
        onProgress: (percent) => {
          if (Math.floor(percent) !== entry.row.percent) update({ percent: Math.floor(percent) });
        },
        onDuplicate: (suggestion) => this.ask(suggestion, signal),
      });
      if (result === null) update({ state: "cancelled" });
      else {
        update({
          state: "done",
          percent: 100,
          note: result.relocated ? "Its folder was deleted, so it is at the top of Raw." : null,
        });
        this.onUploaded(target);
      }
    } catch (error) {
      update({ state: "failed", note: errorCopy(error, "It could not be uploaded.") });
    }
    this.pump();
  }

  private ask(suggestion: DuplicateSuggestion, signal: AbortSignal): Promise<DuplicateChoice> {
    return new Promise((resolve) => {
      const question: PendingDuplicate = {
        suggestion,
        choose: (choice) => {
          this.questions = this.questions.filter((other) => other !== question);
          resolve(choice);
          this.emit();
        },
      };
      signal.addEventListener("abort", () => question.choose("cancel"), { once: true });
      this.questions.push(question);
      this.emit();
    });
  }

  private emit() {
    this.snapshot = { rows: this.entries.map(({ row }) => row), notes: [...this.notes], duplicate: this.questions[0] ?? null };
    this.listeners.forEach((listener) => listener());
  }
}

