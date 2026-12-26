import { rangeWithYear } from "../lib/calendar";
import {
  addLocalDays,
  calendarRange,
  daysBetween,
  formatLocalDate,
  localWeekday,
  parseLocalDate,
  windowDate,
} from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import { compareMetadataInstants } from "../lib/records";
import type { CurrentSchedule, Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import { ownName } from "../year/yearPlan";

export interface Day {
  readonly date: string;
  readonly weekday: number;
}

export function daysFrom(start: string, count: number): readonly Day[] {
  const first = parseLocalDate(start);
  const days: Day[] = [];
  if (!first.ok) return days;
  for (let i = 0; i < count; i++) {
    const day = addLocalDays(first.value, i);
    if (!day.ok) break;
    days.push({
      date: formatLocalDate(day.value),
      weekday: localWeekday(day.value),
    });
  }
  return days;
}

/** The schedule the page opens on, and the grid of weeks that starts there. */
export interface Home {
  readonly schedule: Schedule | null;
  /** The manager chose this schedule, rather than the page picking one. */
  readonly current: boolean;
  /** Week 0 starts here. */
  readonly anchor: string;
  /** The page opens on the weeks with this day: today if the schedule has it. */
  readonly opensOn: string;
  /** Weeks in one page of tiles. */
  readonly block: 4 | 6;
  readonly weeks: PeriodWeeks;
}

/** Without a current schedule, opens on the one running today or the next one
 * after it. Without either, opens on this week. */
export function findHome(
  current: CurrentSchedule | null,
  schedules: readonly Schedule[],
  today: string,
): Home {
  const chosen = current?.kind === "current" ? current.schedule : null;
  const schedule =
    chosen ??
    schedules
      .filter((plan) => plan.end_date >= today)
      .sort(
        (a, b) =>
          a.start_date.localeCompare(b.start_date) ||
          compareMetadataInstants(b.updated_at, a.updated_at),
      )[0] ??
    null;
  if (!schedule) {
    const day = parseLocalDate(today);
    const weekday = day.ok ? localWeekday(day.value) : 0;
    return {
      schedule,
      current: false,
      anchor: windowDate(today, -weekday),
      opensOn: today,
      block: 4,
      weeks: 4,
    };
  }
  const { start_date: start, end_date: end } = schedule;
  const length = Math.ceil((daysBetween(start, end) + 1) / 7);
  return {
    schedule,
    current: chosen !== null,
    anchor: start,
    opensOn: start <= today && today <= end ? today : start,
    block: length > 4 ? 6 : 4,
    // Default to 2 weeks so bars have room for text labels alongside the requests rail.
    weeks: length <= 1 ? 1 : 2,
  };
}

/** The weeks on screen, and the row of week tiles they belong to. */
export interface WeekWindow {
  readonly weeks: PeriodWeeks;
  readonly start: string;
  readonly tilesStart: string;
  readonly tiles: 4 | 6;
  /** Weeks to move for the next or previous row of tiles. */
  readonly step: number;
}

/** The weeks that show `date`. They line up with the home schedule, so a
 * two-week view never starts in the middle of its second week. */
export function weekWindow(
  { anchor, block }: Home,
  date: string,
  weeks: PeriodWeeks,
): WeekWindow {
  const week = Math.floor(daysBetween(anchor, date) / 7);
  const from = (size: number) => Math.floor(week / size) * size;
  const at = (index: number) => windowDate(anchor, index * 7);
  if (weeks === 6) {
    // A four-week schedule is shown with the two weeks before it.
    const start = at(from(block) - (6 - block));
    return { weeks, start, tilesStart: start, tiles: 6, step: block };
  }
  if (weeks === 4) {
    const start = at(from(4));
    return { weeks, start, tilesStart: start, tiles: 4, step: 4 };
  }
  // The first row can be clipped at year 1. Align shorter views to the
  // actual tiles so the selected week still contains the requested date.
  const tilesStart = at(from(block));
  const offset = Math.floor(daysBetween(tilesStart, date) / (weeks * 7));
  return {
    weeks,
    start: windowDate(tilesStart, offset * weeks * 7),
    tilesStart,
    tiles: block,
    step: block,
  };
}

/** Copies can share dates. Prefer the opening schedule, then final ones,
 * then the latest draft, for both the heading and the grid. */
export function calendarOrder(
  schedules: readonly Schedule[],
  homeId: string | undefined,
): readonly Schedule[] {
  const rank = (plan: Schedule) =>
    plan.id === homeId ? 0 : plan.status === "final" ? 1 : 2;
  return [...schedules].sort(
    (a, b) =>
      rank(a) - rank(b) || compareMetadataInstants(b.updated_at, a.updated_at),
  );
}

/** Given unique dates in ascending order, pick the first schedule for each. */
export function scheduleByDate(
  wanted: readonly string[],
  ordered: readonly Schedule[],
): ReadonlyMap<string, Schedule> {
  const owners = new Map<string, Schedule>();
  const range = calendarRange(wanted);
  // Visit the dates each plan can own, in order of preference.
  for (const plan of ordered) {
    if (owners.size === wanted.length) break;
    if (plan.end_date < wanted[0]! || plan.start_date > wanted.at(-1)!)
      continue;
    for (const date of range(plan.start_date, plan.end_date))
      if (!owners.has(date)) owners.set(date, plan);
  }
  return owners;
}

const smallNumbers = ["", "", "two ", "three ", "four ", "five "];
function spanWords(days: number) {
  if (days % 7) return days === 1 ? "day" : plural(days, "day");
  const count = days / 7;
  return `${smallNumbers[count] ?? `${count} `}week${count === 1 ? "" : "s"}`;
}

/** The line under the page title: which dates these are. `ordered` is null
 * when the schedules could not be read. */
export function introText(
  { schedule, current }: Home,
  days: readonly Day[],
  ordered: readonly Schedule[] | null,
  today: string,
): string {
  const first = days[0]?.date ?? today;
  const last = days.at(-1)?.date ?? first;
  const dates = rangeWithYear(first, last);
  const scheduleLabel = (plan: Schedule, isCurrent: boolean) => {
    if (isCurrent) return "the schedule you are working on";
    const custom = ownName(plan);
    return custom ? `the schedule “${custom}”` : "this schedule";
  };
  if (schedule) {
    const { start_date: start, end_date: end } = schedule;
    const name = scheduleLabel(schedule, current);
    if (first >= start && last <= end) return `${dates}, in ${name}`;
    if (first <= start && last >= end) {
      const before = daysBetween(first, start);
      const after = daysBetween(end, last);
      const self = current ? "this schedule" : name;
      if (!after)
        return `${dates}, ${self} and the ${spanWords(before)} before it`;
      if (!before)
        return `${dates}, ${self} and the ${spanWords(after)} after it`;
      return `${dates}, ${self} and the ${before % 7 || after % 7 ? "days" : "weeks"} around it`;
    }
    if (first <= end && last >= start) return `${dates}, partly in ${name}`;
  }
  if (!ordered) return dates;
  const owners = scheduleByDate(
    days.map((day) => day.date),
    ordered,
  );
  const shown = new Map(
    days.flatMap(({ date }) => {
      const owner = owners.get(date);
      return owner ? [[owner.id, owner] as const] : [];
    }),
  );
  const only = [...shown.values()][0];
  if (!only) return `${dates}. There is no schedule for these dates yet.`;
  const missing = days.length - owners.size;
  if (shown.size === 1)
    return `${dates}, ${missing ? "partly in" : "in"} ${scheduleLabel(only, false)}`;
  return `${dates}, across ${plural(shown.size, "schedule")}${
    missing ? `, with no schedule for ${plural(missing, "day")}` : ""
  }`;
}
