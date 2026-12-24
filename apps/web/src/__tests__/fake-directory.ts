/**
 * A folder of `showDirectoryPicker()` in memory. jsdom has none. As on Windows: names that
 * differ only in case are one, and a name the disk cannot hold is refused.
 */
const refusal = (name: string, message = name) => new DOMException(message, name);
const isUnsafe = (name: string) => /["*?<>|:\\/]|^[\s.]|[\s.]$|^$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);

export class FakeFile {
  readonly kind = "file";
  text = "";
  constructor(readonly name: string) {}
}

export class FakeDirectory {
  readonly kind = "directory";
  readonly inside = new Map<string, FakeFile | FakeDirectory>();
  /** Thrown by the next write of a file with this name, or when a folder with it is next made. */
  readonly broken = new Map<string, string>();
  readonly asked: string[] = [];
  /** The answer to a request to write; a promise is a prompt that is still open. */
  permission: string | Promise<string> = "granted";
  /** Deleted by the person, in another window. */
  isGone = false;
  /** How long it takes to drop a file that was not finished. */
  tidying: Promise<void> = Promise.resolve();

  constructor(
    readonly name = "Disk",
    private readonly top?: FakeDirectory,
  ) {}

  private look(name: string) {
    if (this.isGone) throw refusal("NotFoundError");
    if (isUnsafe(name)) throw new TypeError("Name is not allowed.");
    return this.inside.get(name.toLowerCase());
  }

  async requestPermission({ mode }: { mode: string }) {
    this.asked.push(mode);
    return this.permission;
  }

  async getDirectoryHandle(name: string, { create = false } = {}) {
    const found = this.look(name);
    if (found instanceof FakeDirectory) return found;
    if (found) throw refusal("TypeMismatchError");
    if (!create) throw refusal("NotFoundError");
    const { broken } = this.top ?? this;
    const problem = broken.get(name);
    if (problem) throw refusal(problem);
    const made = new FakeDirectory(name, this.top ?? this);
    this.inside.set(name.toLowerCase(), made);
    return made;
  }

  async getFileHandle(name: string, { create = false } = {}) {
    let file = this.look(name);
    if (file instanceof FakeDirectory) throw refusal("TypeMismatchError");
    if (!file) {
      if (!create) throw refusal("NotFoundError");
      file = new FakeFile(name);
      this.inside.set(name.toLowerCase(), file);
    }
    const target = file;
    const disk = this.top ?? this;
    const { broken } = disk;
    return {
      createWritable: async () => {
        // Like the browser, which shows what was written only once it is closed.
        let text = "";
        return {
          write: async (chunk: Uint8Array) => {
            const problem = broken.get(target.name);
            if (problem) {
              broken.delete(target.name);
              throw refusal(problem);
            }
            text += new TextDecoder().decode(chunk);
          },
          close: async () => void (target.text = text),
          abort: () => disk.tidying,
        };
      },
    };
  }

  /** With all that is in it. */
  vanish() {
    this.isGone = true;
    for (const node of this.inside.values()) if (node instanceof FakeDirectory) node.vanish();
  }

  async removeEntry(name: string) {
    const found = this.look(name);
    if (found instanceof FakeDirectory) found.vanish();
    if (!this.inside.delete(name.toLowerCase())) throw refusal("NotFoundError");
  }

  /** `{ "Day 1/A001.mov": "what is in it" }` */
  tree(prefix = ""): Record<string, string> {
    return Object.assign(
      {},
      ...[...this.inside.values()].map((node) =>
        node instanceof FakeDirectory ? node.tree(`${prefix}${node.name}/`) : { [`${prefix}${node.name}`]: node.text },
      ),
    ) as Record<string, string>;
  }

  get handle() {
    return this as unknown as FileSystemDirectoryHandle;
  }
}
