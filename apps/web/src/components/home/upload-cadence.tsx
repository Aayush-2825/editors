"use client";

import * as React from "react";
import { Section, Tooltip } from "@/components/ui";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/hierarchy";
import type { HomeData } from "@/lib/home-wire";
import { CodecIcon } from "@/components/icons/codec-icons";

type Day = HomeData["upload_cadence"]["days"][number];

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** Graphite to indigo, from few to many (DESIGN_SYSTEM 2.3). The first is for none: an empty square. */
const LEVELS = [
  "border border-subtle bg-raised",
  "bg-viz-2",
  "bg-viz-3",
  "bg-viz-4",
  "bg-viz-5",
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

const STEP: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 7, ArrowUp: -7 };

/**
 * How many versions came in on each of the last days: a small calendar whose squares are
 * brighter for more. The number of a day is in its tooltip and is read out in its cell; a
 * finger opens no tooltip, so a day that is tapped is also said under the calendar. The
 * calendar is one stop of the keyboard, and the arrows go from day to day.
 */
export function UploadCadence({ data: { days } }: { data: HomeData["upload_cadence"] }) {
  const most = Math.max(...days.map(({ count }) => count), 0);
  const squares = React.useRef(new Map<string, HTMLElement>());
  const [current, setCurrent] = React.useState<string | null>(null);
  const [tapped, setTapped] = React.useState<string | null>(null);
  const tappedDay = days.find(({ date }) => date === tapped);
  const stop = days.some(({ date }) => date === current) ? current : days.at(-1)?.date;

  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = STEP[event.key];
    const next = step === undefined ? undefined : days[days.findIndex(({ date }) => date === stop) + step];
    if (!next || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    squares.current.get(next.date)?.focus();
  };

  return (
    <Section title={`Uploads in ${days.length} days`} icon={<CodecIcon name="uploads" className="size-4.5" />}>
      <p className="text-body-sm text-fg-secondary">{summaryOf(days, most)}</p>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <table className="text-caption" onKeyDown={onKeyDown}>
          <caption className="sr-only">Uploads by day</caption>
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Week of</span>
              </th>
              {WEEKDAYS.map((name) => (
                <th key={name} scope="col" className="pb-1 text-center font-normal text-fg-muted">
                  <span aria-hidden="true">{name.slice(0, 1)}</span>
                  <span className="sr-only">{name}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeksOf(days).map(([monday, week]) => (
              <tr key={monday}>
                <th scope="row" className="pr-3 text-left font-normal whitespace-nowrap text-fg-muted">
                  {dayText(monday)}
                </th>
                {week.map((day, index) => (
                  <td key={WEEKDAYS[index]} className="p-0.5 pointer-coarse:p-2.5">
                    {day ? (
                      <Square
                        {...day}
                        ref={(node) => {
                          if (node) squares.current.set(day.date, node);
                          else squares.current.delete(day.date);
                        }}
                        level={levelOf(day.count, most)}
                        isStop={day.date === stop}
                        isTapped={day.date === tapped}
                        onTap={() => setTapped(day.date)}
                        onFocus={() => setCurrent(day.date)}
                      />
                    ) : null}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div aria-hidden="true" className="flex items-center gap-1 pb-1 text-caption text-fg-muted">
          <span className="pr-1">Less</span>
          {LEVELS.map((level) => (
            <span key={level} className={cn("size-3 rounded-control", level)} />
          ))}
          <span className="pl-1">More</span>
        </div>
      </div>
      {/* Its cell is read out already. */}
      {tappedDay ? (
        <p aria-hidden="true" data-tapped-day className="text-body-sm text-fg-primary">
          {countText(tappedDay)}
        </p>
      ) : null}
    </Section>
  );
}

const countText = ({ date, count }: Day) =>
  `${dayText(timeOf(date), "short")}: ${count === 0 ? "no uploads" : plural(count, "upload")}`;

interface SquareProps extends Day {
  ref: React.Ref<HTMLSpanElement>;
  level: string | undefined;
  isStop: boolean;
  isTapped: boolean;
  onFocus: () => void;
  onTap: () => void;
}

function Square({ date, count, level, isStop, isTapped, onFocus, onTap, ref }: SquareProps) {
  return (
    <Tooltip content={countText({ date, count })}>
      <span
        ref={ref}
        data-day={date}
        tabIndex={isStop ? 0 : -1}
        onFocus={onFocus}
        onClick={onTap}
        className={cn(
          "relative block size-4.5 rounded-control pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5",
          level,
          isTapped && "pointer-coarse:outline-2 pointer-coarse:outline-fg-strong",
        )}
      >
        <span className="sr-only">{`${dayText(timeOf(date))}: ${count}`}</span>
      </span>
    </Tooltip>
  );
}
