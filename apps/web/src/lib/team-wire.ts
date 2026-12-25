/** What `/workspace/team-dashboard` answers with: names and roles, never an address, a rate or a payout. */
import type { InternalTenantRole, ReviewStatus, TaskPriority, WorkflowSystemCategory } from "@repo/shared";

export interface TeamPerson {
  userId: string;
  name: string;
  role: InternalTenantRole;
  inProgress: number;
  inReview: number;
  overdue: number;
  dueSoon: number;
  deliveredThisWeek: number;
  workload: number;
  inactive: boolean;
  lastActivityAt: string | null;
}

export const TEAM_ALERTS = ["overdue", "due_soon", "inactive"] as const;
export type TeamAlert = (typeof TEAM_ALERTS)[number];

export const TEAM_SORTS = [
  "name",
  "role",
  "inProgress",
  "inReview",
  "overdue",
  "dueSoon",
  "delivered",
  "workload",
  "lastActivity",
] as const;
export type TeamSort = (typeof TEAM_SORTS)[number];

export interface TeamSummary {
  people: number;
  inProgress: number;
  inReview: number;
  overdue: number;
  dueSoon: number;
  deliveredThisWeek: number;
  workload: number;
  /** How many people each alert is about, whichever of them is filtered on. */
  alerts: Record<TeamAlert, number>;
}

export interface TeamFilters {
  role?: InternalTenantRole;
  projectId?: string;
  clientId?: string;
  alert?: TeamAlert;
  sort?: TeamSort;
  direction?: "asc" | "desc";
}

export interface TeamDashboardResponse {
  people: TeamPerson[];
  nextCursor: string | null;
  summary: TeamSummary;
  timeZone: string;
  weekStart: string;
}

export interface TeamPersonTask {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  /** The label the workspace gave the column. */
  status: string;
  category: WorkflowSystemCategory;
  priority: TaskPriority;
  dueAt: string | null;
}

export interface TeamPersonVideo {
  id: string;
  name: string;
  projectId: string;
  projectName: string;
  status: ReviewStatus;
  deliveredAt: string | null;
}

export interface TeamPersonResponse {
  person: TeamPerson;
  tasks: TeamPersonTask[];
  tasksNextCursor: string | null;
  deliverables: TeamPersonVideo[];
  deliverablesNextCursor: string | null;
}
