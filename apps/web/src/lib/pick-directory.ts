type Picker = (options: { id: string; mode: "readwrite" }) => Promise<FileSystemDirectoryHandle>;

/**
 * Asks for a folder on the disk to write into; call it in the event of a click. Null where
 * the browser cannot write folders (Firefox, Safari, phones). It is not in TypeScript's DOM yet.
 */
export async function pickDirectory(): Promise<FileSystemDirectoryHandle | null> {
  const { showDirectoryPicker } = window as { showDirectoryPicker?: Picker };
  return showDirectoryPicker ? showDirectoryPicker.call(window, { id: "raw-download", mode: "readwrite" }) : null;
}

/** They closed the picker, which is no failure. */
export const isDismissed = (error: unknown) => error instanceof DOMException && error.name === "AbortError";
