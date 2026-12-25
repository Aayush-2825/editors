/** What `/workspace/home` answers with: the widgets of the caller's role, in order, each with its data. */
import type { TeamPerson, TeamSummary } from "@/lib/team-wire";

export interface HomeTask {
  taskId: string;
  title: string;
  projectId: string;
  projectName: string;
  dueAt: string | null;
}

export interface HomeData {
  needs_attention: { overdue: TeamPerson[]; inactive: TeamPerson[] };
  kpi_summary: TeamSummary;
  team_table: { people: TeamPerson[]; total: number };
  clips_needing_revision: { tasks: HomeTask[] };
  due_this_week: { tasks: HomeTask[] };
  my_tasks: TeamPerson & { tasks: HomeTask[] };
  upload_cadence: { days: { date: string; count: number }[] };
  /** Of the caller alone. The amounts come without their currency. */
  my_earnings: { owedNowCents: number; approvedThisMonthCents: number; totalEarnedCents: number };
  /** For the owner alone. */
  storage_meter: { usedBytes: number; quotaBytes: number; burstBytes: number };
}

export type HomeWidget = {
  [T in keyof HomeData]: { type: T; size: "half" | "full"; data: HomeData[T] };
}[keyof HomeData];

export interface HomeResponse {
  widgets: HomeWidget[];
}
