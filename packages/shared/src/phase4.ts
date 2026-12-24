import { z } from "zod";
import type { WorkspaceRole } from "./roles.js";
import { expectedRowVersionSchema } from "./statuses.js";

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

const zoneFormats = new Map<string, Intl.DateTimeFormat>();

function zoneFormat(timeZone: string) {
  // Building one is far dearer than using it, and a month of quarter hours uses it thousands of times.
  let format = zoneFormats.get(timeZone);
  if (!format) zoneFormats.set(timeZone, (format = newZoneFormat(timeZone)));
  return format;
}

function newZoneFormat(timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function getTimePartsInZone(date: Date, timeZone: string) {
  const parts = zoneFormat(timeZone).formatToParts(date);
  const map = new Map(parts.map((p) => [p.type, p.value]));
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const rawHour = Number(map.get("hour") ?? "0");
  return {
    weekday: weekdayMap[map.get("weekday") ?? "Mon"] ?? 1,
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(map.get("minute") ?? "0"),
  };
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

  // Step in 15-minute increments for exact timezone/DST accuracy without heavy loops
  // For very long gaps (> 30 days), cap the scan at 30 days (~720h) which is far past 48h.
  const maxSpanMs = 30 * 24 * 60 * 60 * 1000;
  const clampedStartMs = Math.max(start.getTime(), end.getTime() - maxSpanMs);
  const stepMs = 15 * 60 * 1000;

  let businessMinutes = 0;
  for (let cursor = clampedStartMs; cursor < end.getTime(); cursor += stepMs) {
    const sliceEnd = Math.min(cursor + stepMs, end.getTime());
    const sliceMinutes = (sliceEnd - cursor) / 60_000;
    const midpoint = new Date((cursor + sliceEnd) / 2);
    const { weekday, hour, minute } = getTimePartsInZone(midpoint, timeZone);
    if (!workdays.has(weekday)) continue;
    const hourFraction = hour + minute / 60;
    if (hourFraction >= startHour && hourFraction < endHour) {
      businessMinutes += sliceMinutes;
    }
  }

  return Math.round((businessMinutes / 60) * 100) / 100;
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
