import { z } from "zod";
import type { WorkspaceRole } from "./roles.js";
import { expectedRowVersionSchema } from "./statuses.js";
import { inZone, instantAt } from "./timing.js";

export const DEFAULT_INACTIVITY_BUSINESS_HOURS = 48;

/**
 * D6: `per_deliverable` pays once per deliverable on final approval; `per_task`
 * once per (task, editor) when the task reaches `approved`; `fixed_project`
 * never accrues automatically. Also the values of `editor_ledger_entries.accrual_mode`.
 */
export const PAYOUT_RATE_MODES = ["per_deliverable", "per_task", "fixed_project"] as const;
export type PayoutRateMode = (typeof PAYOUT_RATE_MODES)[number];
export const payoutRateModeSchema = z.enum(PAYOUT_RATE_MODES);

export const LEDGER_ENTRY_TYPES = ["earning", "tip", "adjustment"] as const;
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];
export const ledgerEntryTypeSchema = z.enum(LEDGER_ENTRY_TYPES);

/** Must equal `PAYOUT_REQUEST_STATES` in `@repo/domain` (alignment test there). */
export const PAYOUT_REQUEST_STATUSES = [
  "pending",
  "approved",
  "paid",
  "rejected",
  "cancelled",
] as const;
export type PayoutRequestStatus = (typeof PAYOUT_REQUEST_STATUSES)[number];
export const payoutRequestStatusSchema = z.enum(PAYOUT_REQUEST_STATUSES);

export const DASHBOARD_WIDGET_TYPES = [
  "priority_hero",
  "kpi_summary",
  "workload_table",
  "inactivity_alerts",
  "upload_cadence",
  "clips_needing_revision",
  "editor_payouts",
  "storage_meter",
] as const;
export type DashboardWidgetType = (typeof DASHBOARD_WIDGET_TYPES)[number];
export const dashboardWidgetTypeSchema = z.enum(DASHBOARD_WIDGET_TYPES);

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface BusinessHoursOptions {
  /** 0 = Sunday .. 6 = Saturday. Defaults to Mon-Fri [1,2,3,4,5]. */
  workdays?: readonly number[];
  /** Inclusive start hour in local/workspace timezone (0-23). Default 9. */
  startHour?: number;
  /** Exclusive end hour in local/workspace timezone (1-24). Default 18. */
  endHour?: number;
  /** IANA timezone string (e.g. "America/New_York", "Asia/Kolkata", "UTC"). */
  timeZone?: string;
}

/**
 * Computes elapsed business hours between `start` and `end`, respecting
 * configurable workdays, business hours, and IANA timezone.
 */
export function businessHoursBetween(
  start: Date,
  end: Date,
  options: BusinessHoursOptions = {},
): number {
  if (end.getTime() <= start.getTime()) return 0;

  const workdays = new Set(options.workdays ?? [1, 2, 3, 4, 5]);
  const startHour = options.startHour ?? 9;
  const endHour = options.endHour ?? 18;
  const timeZone = options.timeZone ?? "UTC";

  if (endHour <= startHour) return 0;

  // One step per calendar day of the zone: the overlap with that day's open hours.
  // Very long gaps are capped at 30 days, far past the 48 working hours asked about.
  const from = Math.max(start.getTime(), end.getTime() - 30 * DAY_MS);
  const last = inZone(end, timeZone).day;
  let open = 0;
  for (let day = inZone(new Date(from), timeZone).day; day <= last; day += DAY_MS) {
    // `workdays` counts from Sunday, as `Date` does.
    if (!workdays.has(new Date(day).getUTCDay())) continue;
    const opens = instantAt(day + startHour * HOUR_MS, timeZone).getTime();
    const closes = instantAt(day + endHour * HOUR_MS, timeZone).getTime();
    open += Math.max(0, Math.min(closes, end.getTime()) - Math.max(opens, from));
  }

  return Math.round((open / HOUR_MS) * 100) / 100;
}

const FORMULA_INJECTION_PREFIXES = ["=", "+", "-", "@", "\t", "\r"];

/**
 * Escapes a CSV cell to prevent spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * and wraps fields containing commas, quotes, or newlines in double quotes.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let str = String(value);
  if (
    str.length > 0 &&
    FORMULA_INJECTION_PREFIXES.includes(str.charAt(0))
  ) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function toCsvString(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  const headerLine = headers.map((h) => escapeCsvCell(h)).join(",");
  const dataLines = rows.map((row) =>
    row.map((cell) => escapeCsvCell(cell)).join(","),
  );
  return [headerLine, ...dataLines].join("\r\n");
}

export function canViewPayouts(role: WorkspaceRole | null): boolean {
  return (
    role === "agency_owner" ||
    role === "project_manager" ||
    role === "editor"
  );
}

export const upsertCompensationProfileSchema = z.object({
  rateMode: payoutRateModeSchema.default("per_deliverable"),
  rateCents: z.number().int().min(0).max(100_000_000),
  currency: z.string().trim().length(3).toUpperCase().default("USD"),
});

export type UpsertCompensationProfileInput = z.infer<
  typeof upsertCompensationProfileSchema
>;

export const createLedgerAdjustmentSchema = z.object({
  editorUserId: z.string().trim().min(1),
  entryType: z.enum(["tip", "adjustment"]).default("tip"),
  amountCents: z.number().int().refine((n) => n !== 0, "Amount cannot be 0."),
  currency: z.string().trim().length(3).toUpperCase().default("USD"),
  projectId: z.string().trim().min(1).nullable().optional(),
  taskId: z.string().trim().min(1).nullable().optional(),
  note: z.string().trim().min(1).max(500),
});

export type CreateLedgerAdjustmentInput = z.infer<
  typeof createLedgerAdjustmentSchema
>;

/** `PUT .../deliverables/:deliverableId/payable-editor` (A8, D6): who the deliverable's earning goes to. */
export const setPayableEditorSchema = z.object({
  userId: z.string().trim().min(1).nullable(),
  expectedRowVersion: z.number().int().min(0),
});

export type SetPayableEditorInput = z.infer<typeof setPayableEditorSchema>;

export const createPayoutRequestSchema = z.object({
  amountCents: z.number().int().positive().max(100_000_000),
  payoutMethod: z.string().trim().min(1).max(60),
  payoutDetails: z.string().trim().min(1).max(300),
  note: z.string().trim().max(500).optional(),
});

export type CreatePayoutRequestInput = z.infer<
  typeof createPayoutRequestSchema
>;

export const reviewPayoutRequestSchema = z.object({
  status: z.enum(["approved", "paid", "rejected"]),
  expectedRowVersion: expectedRowVersionSchema,
  externalReference: z.string().trim().max(160).optional(),
  note: z.string().trim().max(500).optional(),
});

export type ReviewPayoutRequestInput = z.infer<
  typeof reviewPayoutRequestSchema
>;

export const puckWidgetItemSchema = z.object({
  type: dashboardWidgetTypeSchema,
  props: z
    .object({
      id: z.string().min(1),
      title: z.string().max(120).optional(),
    })
    .passthrough(),
});

export const puckDashboardLayoutSchema = z.object({
  content: z.array(puckWidgetItemSchema).max(20),
  root: z
    .object({
      props: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});

export type PuckDashboardLayout = z.infer<typeof puckDashboardLayoutSchema>;

export function getDefaultDashboardLayoutForRole(
  role: WorkspaceRole | null,
): PuckDashboardLayout {
  if (role === "editor") {
    return {
      root: { props: { title: "Editor Home" } },
      content: [
        {
          type: "priority_hero",
          props: { id: "hero-editor", title: "Priority Action" },
        },
        {
          type: "kpi_summary",
          props: { id: "kpi-editor", title: "My Production KPIs" },
        },
        {
          type: "clips_needing_revision",
          props: { id: "revisions-editor", title: "Clips Needing Revision" },
        },
        {
          type: "upload_cadence",
          props: { id: "cadence-editor", title: "Upload Cadence (14 Days)" },
        },
        {
          type: "editor_payouts",
          props: { id: "payouts-editor", title: "Your Payouts & Tips" },
        },
      ],
    };
  }

  if (role === "scriptwriter") {
    return {
      root: { props: { title: "Scriptwriter Home" } },
      content: [
        {
          type: "priority_hero",
          props: { id: "hero-writer", title: "Assigned Work" },
        },
        {
          type: "kpi_summary",
          props: { id: "kpi-writer", title: "My Script KPIs" },
        },
        {
          type: "upload_cadence",
          props: { id: "cadence-writer", title: "Delivery Cadence (14 Days)" },
        },
      ],
    };
  }

  return {
    root: { props: { title: "Control Room Overview" } },
    content: [
      {
        type: "priority_hero",
        props: { id: "hero-agency", title: "Studio Priority" },
      },
      {
        type: "kpi_summary",
        props: { id: "kpi-agency", title: "Studio Workload KPIs" },
      },
      {
        type: "inactivity_alerts",
        props: {
          id: "inactivity-agency",
          title: "48h Business-Hour Inactivity Alerts",
        },
      },
      {
        type: "workload_table",
        props: { id: "workload-agency", title: "Team Workload Breakdown" },
      },
      {
        type: "upload_cadence",
        props: { id: "cadence-agency", title: "Studio Upload Cadence (14 Days)" },
      },
      {
        type: "storage_meter",
        props: { id: "storage-agency", title: "Storage & Quota" },
      },
    ],
  };
}
