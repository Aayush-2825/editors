import { FileIcon, FileTextIcon, FilmIcon, ImageIcon, MusicIcon, type LucideIcon } from "lucide-react";
import { fileExtension, mayHavePreview, VIDEO_CONTENT_TYPES, type ProjectFileKind } from "@repo/shared";
import { MediaGlyph, ThumbnailFrame, type GlyphShape } from "@/components/ui";
import type { RawFileRow } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";

const words = (text: string) => new Set(text.split(" "));

/** Camera RAW and HEIC are pictures that a browser cannot draw and nothing here converts. */
const PICTURES = words("jpg jpeg png webp gif bmp tif tiff heic heif avif psd svg dng cr2 cr3 crw nef nrw arw srf sr2 raf orf rw2 pef srw x3f iiq 3fr");
const FOOTAGE = words("braw r3d ari arx crm mpg mpeg wmv 3gp mts m2ts");
const SOUND = words("wav mp3 aac m4a aif aiff flac ogg opus wma");
const TEXT = words("pdf doc docx txt md rtf odt pages xls xlsx csv numbers ppt pptx key srt vtt fdx celtx");

function look(name: string): { Icon: LucideIcon; kind: ProjectFileKind; shape: GlyphShape } {
  const ext = fileExtension(name);
  if (Object.hasOwn(VIDEO_CONTENT_TYPES, ext) || FOOTAGE.has(ext)) return { Icon: FilmIcon, kind: "raw", shape: "video" };
  if (PICTURES.has(ext)) return { Icon: ImageIcon, kind: "raw", shape: "image" };
  if (SOUND.has(ext)) return { Icon: MusicIcon, kind: "music", shape: "sound" };
  if (TEXT.has(ext)) return { Icon: FileTextIcon, kind: "doc", shape: "text" };
  return { Icon: FileIcon, kind: "other", shape: "file" };
}

/** What a new file is, judged by its name. */
export const kindOfFile = (name: string) => look(name).kind;

export const isPicture = (name: string) => look(name).shape === "image";

export const isSound = (name: string) => look(name).shape === "sound";

const DRAWN = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

/** The element that shows a type, or null: an SVG or a page could run a script, and a HEIC is not drawn. */
export function playerOf(mimeType = ""): "video" | "audio" | "image" | null {
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  return DRAWN.has(mimeType) ? "image" : null;
}

/** What the server plays of a file stored without a type: `PLAYABLE_EXTENSIONS` of its raw routes. */
const PLAYED = words("jpg jpeg png webp gif mp3 wav m4a ogg");

/** Whether it is worth asking for an address to show it from. The server has the last word. */
export const mayPlay = ({ name, mimeType, media }: RawFileRow) =>
  media.status === "ready" || playerOf(mimeType) !== null || PLAYED.has(fileExtension(name));

export function RawFileIcon({ name }: { name: string }) {
  const { Icon } = look(name);
  return <Icon aria-hidden="true" strokeWidth={ICON_STROKE} />;
}

export const isPreviewComing = ({ media }: RawFileRow) => media.status === "pending" || media.status === "processing";

/** "HEIC", for a name that is cut short or that says nothing. */
export const typeOf = (name: string) => fileExtension(name).slice(0, 5).toUpperCase();

/** Its poster or, without one, an icon of what it is and whether a poster is coming. */
export function RawFilePicture({ file }: { file: RawFileRow }) {
  const { name, media } = file;
  const timecodeMs = media.durationMs ?? undefined;
  if (media.posterUrl) return <ThumbnailFrame flat src={media.posterUrl} timecodeMs={timecodeMs} />;
  const label = isPreviewComing(file) ? "Making a preview" : mayHavePreview(name) ? "No preview" : undefined;
  const { shape } = look(name);
  const type = typeOf(name);
  // What the icon does not say.
  const isPage = shape === "text" || shape === "file";
  return <MediaGlyph shape={shape} badge={isPage ? type : undefined} label={label} timecodeMs={timecodeMs} />;
}
