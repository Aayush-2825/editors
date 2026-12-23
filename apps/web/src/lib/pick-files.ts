export interface PickOptions {
  /** As the `accept` of a file input. */
  accept?: string;
  multiple?: boolean;
  /** A whole folder with everything in it. */
  folder?: boolean;
}

/** Opens the file dialog of the system. Call it in a click. Nothing chosen, nothing happens. */
export function pickFiles({ accept = "", multiple = false, folder = false }: PickOptions, onPicked: (files: File[]) => void) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.multiple = multiple;
  input.webkitdirectory = folder;
  input.addEventListener("change", () => {
    if (input.files?.length) onPicked([...input.files]);
  });
  input.click();
}
