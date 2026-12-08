export { cn } from "./lib/utils";
export {
  CLIP_COLORS,
  getClipColor,
  getInitials,
  type ClipColorKey,
  type ClipColorToken,
} from "./lib/clip-color";
export {
  formatAuditActionLabel,
  formatEmploymentLabel,
  formatRoleLabel,
} from "./lib/labels";

/** Shared widget IDs for configurable studio dashboards (Phase 4). */
export const DASHBOARD_WIDGET_IDS = [
  "task-list",
  "workload-chart",
  "overdue-alerts",
  "deadline-calendar",
  "storage-meter",
  "recent-feedback",
] as const;

export type DashboardWidgetId = (typeof DASHBOARD_WIDGET_IDS)[number];

export * from "./components/alert";
export * from "./components/alert-dialog";
export * from "./components/avatar";
export * from "./components/badge";
export * from "./components/button";
export * from "./components/card";
export * from "./components/checkbox";
export * from "./components/dashboard-widgets";
export * from "./components/dialog";
export * from "./components/dropdown-menu";
export * from "./components/empty";
export * from "./components/field";
export * from "./components/input";
export * from "./components/input-group";
export * from "./components/input-otp";
export * from "./components/label";
export * from "./components/role-badge";
export * from "./components/select";
export * from "./components/separator";
export * from "./components/sheet";
export * from "./components/skeleton";
export * from "./components/sonner";
export * from "./components/spinner";
export * from "./components/status-badge";
export * from "./components/studio-graphics";
export * from "./components/studio-instruments";
export * from "./components/studio-shell";
export * from "./components/switch";
export * from "./components/table";
export * from "./components/tabs";
export * from "./components/textarea";
export * from "./components/toggle-group";
export * from "./components/tooltip";
