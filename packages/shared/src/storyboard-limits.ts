/** STORYBOARDS-PLAN §2.2 and §5.3. Each number has a matching `CHECK` in the database. */
export const STORYBOARD_TITLE_LENGTH = 200;
export const STORYBOARD_ASPECT_RATIOS = ["16:9", "9:16", "1:1", "4:5"] as const;
export type StoryboardAspectRatio = (typeof STORYBOARD_ASPECT_RATIOS)[number];
export const STORYBOARD_FRAME_LIMIT = 300;
export const STORYBOARD_SHOT_NUMBER_LENGTH = 20;
export const STORYBOARD_CAPTION_LENGTH = 2000;
export const STORYBOARD_NOTES_LENGTH = 4000;
export const STORYBOARD_MAX_DURATION_MS = 600_000;
export const STORYBOARD_VERSION_LABEL_LENGTH = 200;
export const STORYBOARD_IMAGE_MAX_BYTES = 25 * 1024 * 1024;
export const STORYBOARD_IMAGE_STATUSES = ["uploading", "ready", "failed"] as const;
export type StoryboardImageStatus = (typeof STORYBOARD_IMAGE_STATUSES)[number];
export const STORYBOARD_EXPORT_AUDIENCES = ["internal", "client"] as const;
export type StoryboardExportAudience = (typeof STORYBOARD_EXPORT_AUDIENCES)[number];
export const STORYBOARD_EXPORT_LAYOUTS = [1, 4, 6] as const;
export const STORYBOARD_EXPORT_STATUSES = ["pending", "ready", "failed"] as const;
export type StoryboardExportStatus = (typeof STORYBOARD_EXPORT_STATUSES)[number];
/** What may be sent. The worker judges the bytes, whatever the request declared. */
export const STORYBOARD_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
/** Refused before it is decoded: a small file can claim an enormous picture. */
export const STORYBOARD_IMAGE_MAX_PIXELS = 50_000_000;
export const STORYBOARD_IMAGE_DISPLAY_PX = 1600;
export const STORYBOARD_IMAGE_THUMB_PX = 320;
/** An export is a copy to take away, not stored work. */
export const STORYBOARD_EXPORT_HOURS = 24;
/** PDFs one requester may have waiting on one board; a guest is counted by their link, not their session. */
export const STORYBOARD_EXPORT_PENDING_MAX = 3;
