/** P3-A2: deleted items, saved view choices and the workspace's time zone. */

import { z } from "zod";

/** How long a deleted item can be restored before the worker removes it (HUB-PLAN Q1). */
export const PURGE_AFTER_DAYS = 30;

/** The lists a person can save their view of (MASTER §6, P3-A2). */
export const VIEW_PREFERENCE_SCOPES = ["clients", "containers", "edited", "raw", "tasks", "shares", "tree"] as const;
export type ViewPreferenceScope = (typeof VIEW_PREFERENCE_SCOPES)[number];
/**
 * Every scope the server keeps. `scripts` is apart until a web page saves it, so that the
 * web's own list of preferences need not name it yet.
 */
export const STORED_VIEW_PREFERENCE_SCOPES = [...VIEW_PREFERENCE_SCOPES, "scripts"] as const;
export type StoredViewPreferenceScope = (typeof STORED_VIEW_PREFERENCE_SCOPES)[number];
export const VIEW_PREFERENCE_BYTES = 4096;
/** How wide a script is read. */
export const SCRIPT_WIDTHS = ["standard", "wide", "two_column"] as const;
export type ScriptWidth = (typeof SCRIPT_WIDTHS)[number];

const sort = z.enum(["created_desc", "created_asc", "updated_desc", "name_asc", "name_desc"]);
/** A list shown as cards or rows. */
const cards = z
  .strictObject({ lens: z.enum(["grid", "list"]), sort, cardSize: z.enum(["small", "medium", "large"]), showDetails: z.boolean() })
  .partial();

/**
 * What can be saved of each list: choices only, never the id or the name of a
 * project or a folder, so that a saved view tells nothing to whoever lost access.
 */
export const viewPreferenceSchemas: Record<StoredViewPreferenceScope, z.ZodType<Record<string, unknown>>> = {
  clients: cards,
  containers: cards,
  edited: cards,
  raw: cards,
  shares: cards,
  tasks: z.strictObject({ lens: z.enum(["board", "list"]), sort, showDetails: z.boolean() }).partial(),
  tree: z.strictObject({ collapsed: z.boolean() }).partial(),
  scripts: z.strictObject({ width: z.enum(SCRIPT_WIDTHS) }).partial(),
};

/** An IANA zone name is far shorter. */
export const TIME_ZONE_LENGTH = 64;

/** The sections a Home can hold (DASHBOARDS-CUSTOMISATION-PLAN §5.3). */
export const HOME_WIDGET_TYPES = [
  "needs_attention",
  "kpi_summary",
  "team_table",
  "alerts",
  "upload_cadence",
  "clips_needing_revision",
  "my_tasks",
  "my_reviews",
  "due_this_week",
  "my_earnings",
  "storage_meter",
  "recent_activity",
] as const;
export type HomeWidgetType = (typeof HOME_WIDGET_TYPES)[number];
