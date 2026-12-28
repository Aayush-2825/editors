/** What goes from Edited and Raw into a script (SCRIPTS-V2-PLAN §12.1): ids, never names or addresses. */

export type ScriptMedia =
  | { type: "video"; projectId: string; deliverableId: string; versionId: string }
  /** `isNote`: a small text file, whose words may be pasted instead. */
  | { type: "file"; projectId: string; fileId: string; isPicture: boolean; isNote: boolean }
  | { type: "folder" };

/** Its own type, so that neither the editor nor another page takes a drag of this for text. */
export const MEDIA_TYPE = "application/x-codec-script-media";
const NOTE_BYTES = 100 * 1024;

export const isNoteFile = (name: string, sizeBytes: number) => /\.(txt|md)$/i.test(name) && sizeBytes <= NOTE_BYTES;

export function setMediaData(transfer: DataTransfer, items: readonly ScriptMedia[]) {
  transfer.setData(MEDIA_TYPE, JSON.stringify(items));
  // A move within Raw and a link into the script are both this drag.
  transfer.effectAllowed = "copyMove";
}

export const hasMedia = (transfer: DataTransfer | null) => transfer?.types.includes(MEDIA_TYPE) ?? false;

export function readMedia(transfer: DataTransfer): ScriptMedia[] {
  try {
    const items: unknown = JSON.parse(transfer.getData(MEDIA_TYPE));
    return Array.isArray(items) ? (items as ScriptMedia[]) : [];
  } catch {
    return [];
  }
}

/** By its name: a resolved file does not say what it holds. */
export const isPictureName = (name: string) => /\.(avif|gif|jpe?g|png|webp)$/i.test(name);

/** The block that stands for one item. */
export const blockFor = (
  item: Exclude<ScriptMedia, { type: "folder" }>,
): { type: "videoEmbed" | "assetCard"; props: Record<string, string> } =>
  item.type === "video"
    ? { type: "videoEmbed", props: { deliverableId: item.deliverableId, versionId: item.versionId } }
    : { type: "assetCard", props: { kind: "project_file", assetId: item.fileId } };
