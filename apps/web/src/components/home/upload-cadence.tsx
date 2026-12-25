import { Section } from "@/components/ui";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/hierarchy";
import type { HomeData } from "@/lib/home-wire";

/** One hue from few to many (DESIGN_SYSTEM 3): the number stands under every shade. */
const SHADES = ["bg-viz-1", "bg-viz-2", "bg-viz-3", "bg-viz-4", "bg-viz-5"] as const;
const shadeOf = (count: number, most: number) =>
  count === 0 ? "border border-subtle bg-inset" : SHADES[Math.ceil((count / most) * SHADES.length) - 1];

/** The days are the workspace's own, so they are written as they came and not moved to another zone. */
const dayText = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** How many versions came in on each day of the last fortnight, a week a line. */
export function UploadCadence({ data: { days } }: { data: HomeData["upload_cadence"] }) {
  const total = days.reduce((sum, { count }) => sum + count, 0);
  const most = Math.max(...days.map(({ count }) => count), 1);
  return (
    <Section title={`Uploads in ${days.length} days`}>
      <p className="text-body-sm text-fg-secondary tabular-nums">{plural(total, "upload")}</p>
      <ol aria-label="Uploads by day" className="grid grid-cols-7 gap-x-0.5 gap-y-3">
        {days.map(({ date, count }) => (
          <li key={date} className="flex min-w-0 flex-col items-center text-caption tabular-nums">
            <span aria-hidden="true" className={cn("mb-1 h-6 w-full", shadeOf(count, most))} />
            <span className={count === 0 ? "text-fg-muted" : "font-semibold text-fg-strong"}>{count}</span>{" "}
            <span className="whitespace-nowrap text-fg-muted">{dayText(date)}</span>
          </li>
        ))}
      </ol>
    </Section>
  );
}
