/** Files and folders from disk, dropped or picked, and what becomes of them in the raw tree. */
import { RAW_FOLDER_LIMITS } from "@repo/shared";
import { api, ApiClientError } from "./api-client";
import { patiently } from "./patiently";

export const DROP_LIMITS = { folders: 500, files: 2000 } as const;

const FOLDER_NAME_LENGTH = 120;
/** What an operating system leaves in folders, which nobody means to upload. */
const LITTER = /^(\.DS_Store|Thumbs\.db|desktop\.ini|\._.*)$/i;

type Path = readonly string[];

export interface Dropped {
  /** Every folder, also an empty one. */
  folders: Path[];
  files: { path: Path; file: File }[];
}

const tooMany = ({ folders, files }: Dropped) => folders.length > DROP_LIMITS.folders || files.length > DROP_LIMITS.files;

/** One call of `readEntries` gives at most 100. */
async function entriesOf(folder: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = folder.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const some = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (some.length === 0) return all;
    all.push(...some);
  }
}

async function walk(entry: FileSystemEntry, path: Path, into: Dropped): Promise<void> {
  if (tooMany(into)) return;
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    into.files.push({ path, file });
    return;
  }
  const inside = [...path, entry.name];
  into.folders.push(inside);
  for (const child of await entriesOf(entry as FileSystemDirectoryEntry)) await walk(child, inside, into);
}

/** Call it in the event itself: the browser empties `data` when the event is over. */
export async function readDrop(data: DataTransfer): Promise<Dropped> {
  const items = [...data.items].filter((item) => item.kind === "file");
  const entries = items.map((item) => item.webkitGetAsEntry?.() ?? item.getAsFile());
  const dropped: Dropped = { folders: [], files: [] };
  for (const entry of entries) {
    if (entry instanceof File) dropped.files.push({ path: [], file: entry });
    else if (entry) await walk(entry, [], dropped);
  }
  return dropped;
}

/** From a file input. With `webkitdirectory` a file knows its folders, and an empty folder is not told of. */
export function readPicked(files: Iterable<File>): Dropped {
  const dropped: Dropped = { folders: [], files: [] };
  for (const file of files) {
    const path = (file.webkitRelativePath || file.name).split("/").slice(0, -1);
    if (path.length > 0) dropped.folders.push(path);
    dropped.files.push({ path, file });
  }
  return dropped;
}

export interface DropPlan extends Dropped {
  /** The names of the levels that were joined into the deepest one there may be. */
  joined: string[];
}

/** Two names that differ only in case are one folder, as the server sees it. */
const keyOf = (path: Path) => path.map((name) => name.toLowerCase()).join("\n");

/**
 * What a drop into a folder at `depth` (0 is the raw root) makes: its folders from the
 * top down, each once, and its files with the folder they go to. Levels past the
 * deepest become one folder, "A / B". Or why nothing of it can be taken.
 */
export function planDrop(dropped: Dropped, depth: number): DropPlan | { refused: string } {
  const files = dropped.files.filter(({ file }) => !LITTER.test(file.name));
  const room = RAW_FOLDER_LIMITS.depth - depth;
  const isDeep = (path: Path) => path.length > room;
  if (room === 0 && dropped.folders.length > 0) return { refused: "Folders can go eight levels deep." };

  const joined = new Set<string>();
  const fit = (path: Path): Path => {
    const names = path.map((name) => name.trim());
    if (isDeep(path)) {
      const last = names.splice(room - 1).join(" / ");
      names.push(last);
      joined.add(last);
    }
    return names.map((name) => name.slice(0, FOLDER_NAME_LENGTH).trim());
  };
  const folders = new Map<string, Path>();
  for (const path of dropped.folders) {
    const fitted = fit(path);
    fitted.forEach((_, index) => {
      const above = fitted.slice(0, index + 1);
      if (!folders.has(keyOf(above))) folders.set(keyOf(above), above);
    });
  }
  const placed = files.map(({ path, file }) => ({ path: fit(path), file }));
  const plan = { folders: [...folders.values()].sort((a, b) => a.length - b.length), files: placed, joined: [...joined] };
  if (plan.folders.length > DROP_LIMITS.folders) return { refused: "At most 500 folders can be added at once." };
  if (plan.files.length > DROP_LIMITS.files) return { refused: "At most 2,000 files can be added at once." };
  return plan;
}

const isTaken = (error: unknown) => error instanceof ApiClientError && error.code === "RAW_FOLDER_NAME_TAKEN";

/**
 * Finds or makes the folders of a drop. The same path is made once, however many files
 * ask for it at the same time; one that failed is tried again when next asked for.
 */
export function folderMaker(projectId: string, rootId: string | null) {
  const made = new Map<string, Promise<string | null>>();
  const levels = new Map<string | null, Promise<Map<string, string>>>();
  /** Made by this drop, so nothing is in them that it did not make. */
  const fresh = new Set<string | null>();

  const existing = async (parentId: string | null, name: string) => {
    if (fresh.has(parentId)) return undefined;
    let level = levels.get(parentId);
    if (!level) {
      level = patiently(() => api.listRaw(projectId, { folderId: parentId ?? undefined, limit: 10 })).then(
        ({ folders }) => new Map(folders.map((folder) => [folder.name.toLowerCase(), folder.id])),
      );
      levels.set(parentId, level);
      level.catch(() => levels.delete(parentId));
    }
    return (await level).get(name.toLowerCase());
  };

  const make = async (path: Path): Promise<string> => {
    const parentId = await ensure(path.slice(0, -1));
    const name = path.at(-1)!;
    const found = await existing(parentId, name);
    if (found) return found;
    const key = crypto.randomUUID();
    try {
      const { folder } = await patiently(() => api.createRawFolder(projectId, { parentId, name }, key));
      fresh.add(folder.id);
      return folder.id;
    } catch (error) {
      if (!isTaken(error)) throw error;
      // Someone else made it in the meantime.
      levels.delete(parentId);
      fresh.delete(parentId);
      const theirs = await existing(parentId, name);
      if (theirs) return theirs;
      throw error;
    }
  };

  function ensure(path: Path): Promise<string | null> {
    if (path.length === 0) return Promise.resolve(rootId);
    const key = keyOf(path);
    let folder = made.get(key);
    if (!folder) {
      folder = make(path);
      made.set(key, folder);
      folder.catch(() => made.delete(key));
    }
    return folder;
  }
  return ensure;
}
