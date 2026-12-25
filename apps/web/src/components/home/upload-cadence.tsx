import { Section, Tooltip } from "@/components/ui";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/hierarchy";
import type { HomeData } from "@/lib/home-wire";

type Day = HomeData["upload_cadence"]["days"][number];

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** One hue from few to many (DESIGN_SYSTEM 3), with ink that can be read on each. The first is for none. */
const LEVELS = [
  "bg-raised",
  "bg-viz-2 text-fg-strong",
  "bg-viz-3 text-fg-strong",
  "bg-viz-4 text-accent-fg",
  "bg-viz-5 text-accent-fg",
] as const;
const STEPS = LEVELS.length - 1;
/** At least one upload a step: in a quiet fortnight a single upload is still a dark square, not the brightest. */
const levelOf = (count: number, most: number) => LEVELS[Math.ceil((count / Math.max(most, STEPS)) * STEPS)];

/** The days are the workspace's own, so they are read as they came and not moved to another zone. */
const timeOf = (date: string) => Date.parse(`${date}T00:00:00Z`);
const dayText = (time: number, weekday?: "short") =>
  new Date(time).toLocaleDateString("en-GB", { weekday, day: "numeric", month: "short", timeZone: "UTC" }).replace(",", "");

/** Weeks from Monday to Sunday, with nothing where a week reaches past the days there are. */
function weeksOf(days: readonly Day[]) {
  const weeks = new Map<number, (Day | undefined)[]>();
  for (const day of days) {
    const time = timeOf(day.date);
    const weekday = (new Date(time).getUTCDay() + 6) % 7;
    const monday = time - weekday * DAY_MS;
    const week = weeks.get(monday) ?? Array.from({ length: 7 }, () => undefined);
    week[weekday] = day;
    weeks.set(monday, week);
  }
  return [...weeks];
}

function summaryOf(days: readonly Day[], most: number) {
  const total = days.reduce((sum, { count }) => sum + count, 0);
  if (total === 0) return "No uploads";
  const busiest = days.filter(({ count }) => count === most);
  return busiest.length === 1 && total > most
    ? `${plural(total, "upload")}, most on ${dayText(timeOf(busiest[0]!.date), "short")}`
    : plural(total, "upload");
}

/** How many versions came in on each of the last days: a calendar whose squares are brighter for more. */
export function UploadCadence({ data: { days } }: { data: HomeData["upload_cadence"] }) {
  const most = Math.max(...days.map(({ count }) => count), 0);
  return (
    <Section title={`Uploads in ${days.length} days`}>
      <p className="text-body-sm text-fg-secondary tabular-nums">{summaryOf(days, most)}</p>
      <div className="flex flex-col gap-2">
        <table className="w-full table-fixed text-caption tabular-nums">
          <caption className="sr-only">Uploads by day</caption>
          <thead>
            <tr>
              <th scope="col" className="w-14">
                <span className="sr-only">Week of</span>
              </th>
              {WEEKDAYS.map((name) => (
                <th key={name} scope="col" className="pb-1 text-center font-normal text-fg-muted">
                  <span aria-hidden="true">{name.slice(0, 3)}</span>
                  <span className="sr-only">{name}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeksOf(days).map(([monday, week]) => (
              <tr key={monday}>
                <th scope="row" className="pr-2 text-left font-normal whitespace-nowrap text-fg-muted">
                  {dayText(monday)}
                </th>
                {week.map((day, index) => (
                  <td key={WEEKDAYS[index]} className="p-0.5">
                    {day ? <Square {...day} level={levelOf(day.count, most)} /> : null}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div aria-hidden="true" className="flex items-center justify-end gap-1 text-caption text-fg-muted">
          <span className="pr-1">Less</span>
          {LEVELS.map((level) => (
            <span key={level} className={cn("size-3 rounded-sm", level)} />
          ))}
          <span className="pl-1">More</span>
        </div>
      </div>
    </Section>
  );
}

/** The count is on the square, so nothing is told by colour or by hovering alone; none is an empty square. */
function Square({ date, count, level }: Day & { level: string | undefined }) {
  const time = timeOf(date);
  return (
    <Tooltip content={`${dayText(time, "short")}: ${count === 0 ? "no uploads" : plural(count, "upload")}`}>
      <span className={cn("flex h-9 items-center justify-center rounded-sm font-semibold sm:h-14 sm:text-body-sm", level)}>
        <span className="sr-only">{`${dayText(time)}: `}</span>
        <span className={cn(count === 0 && "sr-only")}>{count}</span>
      </span>
    </Tooltip>
  );
}
