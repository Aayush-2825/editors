/** Files and folders as a browser hands them over in a drop. jsdom has no DataTransfer. */
type Tree = { [name: string]: Tree | File };

export const file = (name: string, content = "x", type = "") => new File([content], name, { type });

function entry(name: string, node: Tree | File): FileSystemEntry {
  if (node instanceof File) {
    return { isFile: true, isDirectory: false, name, file: (done: (f: File) => void) => done(node) } as unknown as FileSystemEntry;
  }
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => {
      // A browser gives a folder in parts, and nothing when it is through.
      const left = Object.entries(node).map(([child, value]) => entry(child, value));
      return { readEntries: (done: (entries: FileSystemEntry[]) => void) => done(left.splice(0, 2)) };
    },
  } as unknown as FileSystemEntry;
}

export function fromDisk(tree: Tree) {
  return {
    types: ["Files"],
    dropEffect: "none",
    items: Object.entries(tree).map(([name, node]) => ({
      kind: "file",
      webkitGetAsEntry: () => entry(name, node),
      getAsFile: () => (node instanceof File ? node : null),
    })),
  } as unknown as DataTransfer;
}
