import { toCsvString } from "@repo/shared";

export interface TeamCsvRow {
  readonly name: string;
  readonly role: string;
  readonly inProgress: number;
  readonly inReview: number;
  readonly overdue: number;
  readonly dueSoon: number;
  readonly deliveredThisWeek: number;
  readonly workload: number;
  readonly lastActivityAt: string | null;
  readonly inactive: boolean;
}

/** The dashboard as a file, at most `limit` people; a file cut short says so. */
export function teamCsv(people: readonly TeamCsvRow[], limit: number): string {
  const csv = toCsvString(
    ["Name", "Role", "In progress", "In review", "Overdue", "Due soon (48h)", "Delivered this week", "Workload", "Last activity", "Inactive"],
    people
      .slice(0, limit)
      .map((p) => [
        p.name,
        p.role,
        p.inProgress,
        p.inReview,
        p.overdue,
        p.dueSoon,
        p.deliveredThisWeek,
        p.workload,
        p.lastActivityAt ?? "",
        p.inactive ? "YES" : "NO",
      ]),
  );
  return people.length > limit ? `${csv}\r\nOnly the first ${limit} people are included.` : csv;
}
