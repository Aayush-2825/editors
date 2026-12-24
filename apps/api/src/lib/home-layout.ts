/**
 * Which sections each role's Home holds, and what a reader must be allowed for
 * each (DASHBOARDS-CUSTOMISATION-PLAN §3): a layout can show less than it names,
 * never more.
 */
import type { Action } from "@repo/authz";
import type { HomeWidgetType, TenantRole } from "@repo/shared";

type Placed = readonly [HomeWidgetType, "half" | "full"];

const MANAGER: readonly Placed[] = [
  ["needs_attention", "full"],
  ["kpi_summary", "full"],
  ["team_table", "full"],
  ["upload_cadence", "half"],
];
const MAKER: readonly Placed[] = [
  ["clips_needing_revision", "full"],
  ["due_this_week", "half"],
  ["my_tasks", "full"],
];
const LAYOUTS: Partial<Record<TenantRole, readonly Placed[]>> = {
  agency_owner: [...MANAGER, ["storage_meter", "half"]],
  project_manager: MANAGER,
  editor: [...MAKER, ["upload_cadence", "half"], ["my_earnings", "half"]],
  scriptwriter: MAKER,
};

/** What a reader must be allowed for a widget to be theirs; every Home needs `view_studio`. */
const WIDGET_ACTION: Partial<Record<HomeWidgetType, Action>> = {
  needs_attention: "view_team_workload",
  kpi_summary: "view_team_workload",
  team_table: "view_team_workload",
  storage_meter: "view_billing",
  my_earnings: "view_payouts",
};

export function homeLayout(role: TenantRole, may: (action: Action) => boolean): readonly Placed[] {
  return (LAYOUTS[role] ?? []).filter(([type]) => !WIDGET_ACTION[type] || may(WIDGET_ACTION[type]));
}
