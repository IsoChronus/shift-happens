import { weekdayOffset } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import {
  localWeekday,
  moveDate,
  parseLocalDate,
  sundayFirst,
  windowDate,
} from "../lib/localDate";
import { scheduleDays, type PeriodWeeks } from "../lib/periods";
import { compareMetadataInstants } from "../lib/records";
import { anchoredTwoWeekRange } from "../lib/schedulingPolicy";
import type { Schedule } from "../lib/schedules";
import type { BoardDay } from "./useBoardNavigation";

/** Which schedule a day outside the open one belongs to. */
export type NeighborSide = "previous" | "next";

export interface StripWeek {
  readonly first: string;
  readonly last: string;
  readonly dates: readonly string[];
  /** Null for a week that holds a day of the open schedule. */
  readonly side: NeighborSide | null;
  readonly shown: boolean;
}

export interface NeighborSchedules {
  readonly previous: readonly Schedule[];
  readonly next: readonly Schedule[];
}

const mostWeeks = 6;

/** Only the pay-period view follows the anchor's weekday. */
export function boardWeekStart(
  weeks: PeriodWeeks,
  workweekStart: Weekday,
  payPeriodStart: string | null,
): Weekday {
  if (weeks !== 2 || !payPeriodStart) return workweekStart;
  const anchor = parseLocalDate(payPeriodStart);
  return anchor.ok ? sundayFirst[localWeekday(anchor.value)] : workweekStart;
}

/** The first day of the week that turning the page leads to, if it can turn. */
export function turnedPage(
  strip: { weeks: readonly StripWeek[]; from: number; size: number },
  step: number,
): string | undefined {
  // Back is the page that holds the week before this one: the last page can
  // overlap it, so a full page back could skip a week.
  if (step < 0) return strip.weeks[strip.from - 1]?.first;
  const last = strip.weeks.length - strip.size;
  if (strip.from >= last) return undefined;
  // The last weeks can overlap the ones before them, so only the very last
  // week leads to them.
  const at = strip.from + strip.size;
  return strip.weeks[at > last ? strip.weeks.length - 1 : at]?.first;
}

/**
 * The schedules right before and right after this one, nearest first, as far
 * as the longest view can reach. Two drafts can cover the same dates, so a
 * final schedule wins, then the nearest one, then the newest.
 */
export function neighboringSchedules(
  schedules: readonly Schedule[],
  current: Schedule,
  reachDays = 7,
): NeighborSchedules {
  const others = schedules.filter(
    (s) => s.id !== current.id && s.archived_at === null,
  );
  const chain = (forward: boolean) => {
    const found: Schedule[] = [];
    let edge = forward ? current.end_date : current.start_date;
    const limit = windowDate(edge, (forward ? 7 : -7) * mostWeeks);
    while (edge && limit && (forward ? edge < limit : edge > limit)) {
      // A wider pay-period read must not displace the board's chosen
      // neighbor with a more distant final schedule.
      const near = windowDate(edge, forward ? 7 : -7);
      const far = windowDate(edge, forward ? reachDays : -reachDays);
      const distant = (s: Schedule) =>
        forward ? s.start_date > near : s.end_date < near;
      const [best] = others
        .filter((s) =>
          forward
            ? s.start_date > edge && s.start_date <= far
            : s.end_date < edge && s.end_date >= far,
        )
        .sort(
          (a, b) =>
            Number(distant(a)) - Number(distant(b)) ||
            Number(a.status === "draft") - Number(b.status === "draft") ||
            (forward
              ? a.start_date.localeCompare(b.start_date)
              : b.end_date.localeCompare(a.end_date)) ||
            compareMetadataInstants(b.created_at, a.created_at),
        );
      if (!best) break;
      found.push(best);
      edge = forward ? best.end_date : best.start_date;
    }
    return found;
  };
  return { previous: chain(false), next: chain(true) };
}

/**
 * The weeks of the strip above the board and the days it shows. A schedule
 * shorter than the chosen length uses weeks from neighboring schedules.
 * Prefer the matching half of a pay period, otherwise look forward first.
 */
export function boardWeeks({
  start,
  end,
  weekStart: workweekStart,
  payPeriodStart,
  weeks,
  anchor,
  neighbors,
}: {
  start: string;
  end: string;
  weekStart: Weekday;
  /** The first day of any pay period. */
  payPeriodStart: string | null;
  weeks: PeriodWeeks;
  anchor: string;
  neighbors: NeighborSchedules;
}) {
  const parsed = parseLocalDate(start);
  if (!parsed.ok || end < start) return null;
  const weekStart = boardWeekStart(weeks, workweekStart, payPeriodStart);
  const firstWeek = windowDate(start, -weekdayOffset(parsed.value, weekStart));
  // At either end of the calendar, a week may have fewer than seven days.
  const weekEnd = (first: string) => {
    if (first !== "0001-01-01") return windowDate(first, 6);
    const day = parseLocalDate(first);
    return day.ok
      ? windowDate(first, 6 - weekdayOffset(day.value, weekStart))
      : "";
  };
  const nextWeek = (first: string) =>
    first === "0001-01-01" ? moveDate(weekEnd(first), 1) : moveDate(first, 7);
  const priorWeek = (first: string) =>
    first === "0001-01-01" ? "" : windowDate(first, -7);
  const own: string[] = [];
  for (let at = firstWeek; at && at <= end; at = nextWeek(at)) own.push(at);

  const covers = (list: readonly Schedule[], first: string, last: string) =>
    list.some((s) => s.start_date <= last && s.end_date >= first);
  const reach = (
    list: readonly Schedule[],
    from: string,
    step: (date: string) => string,
  ) => {
    const found: string[] = [];
    for (
      let at = step(from);
      at && found.length < mostWeeks && covers(list, at, weekEnd(at));
      at = step(at)
    )
      found.push(at);
    return found;
  };
  const after = reach(neighbors.next, own.at(-1)!, nextWeek);
  const before = reach(neighbors.previous, own[0]!, priorWeek);
  // A schedule can start in the second week of a pay period.
  const payPeriod =
    weeks === 2 && payPeriodStart
      ? anchoredTwoWeekRange(own[0]!, payPeriodStart, weekStart)
      : null;
  const lead = payPeriod && payPeriod.start < own[0]! ? 1 : 0;
  const fill = (total: number, keepPrevious = 0) => {
    if (total === 2 && own.length === 1 && lead && before.length)
      return [before[0]!, ...own];
    const room = Math.max(0, total - own.length);
    const next = Math.min(after.length, Math.max(0, room - keepPrevious));
    const previous = Math.min(before.length, room - next);
    return [
      ...before.slice(0, previous).reverse(),
      ...own,
      ...after.slice(0, next),
    ];
  };
  const weekOf = (list: readonly string[]) =>
    list.findIndex((first) => anchor >= first && anchor <= weekEnd(first));

  let list = fill(weeks);
  let at = weekOf(list);
  // A tile of a neighboring week was chosen, or the length got shorter while
  // one was on screen: keep the tiles that lead back.
  if (at < 0) {
    // The pay-period view can show a previous week even when later weeks
    // would fill the strip. Reserve its place and the weeks back to this one.
    const longest = fill(mostWeeks, weekOf(before) + 1);
    at = weekOf(longest);
    if (at >= 0) list = longest;
  }
  const reached = at >= 0;
  const ownAt = list.indexOf(own[0]!);
  if (!reached) at = ownAt;
  const size = Math.min(weeks, list.length);
  // Weeks of this schedule keep their pairs whatever stands beside them.
  const inOwn = at >= ownAt && at < ownAt + own.length;
  const from =
    inOwn && size <= own.length
      ? ownAt +
        Math.max(
          0,
          Math.min(
            Math.floor((at - ownAt + lead) / size) * size - lead,
            own.length - size,
          ),
        )
      : Math.max(0, Math.min(at - (at % size), list.length - size));

  const strip: StripWeek[] = list.map((first, index) => {
    const last = weekEnd(first);
    const dates = scheduleDays(first, last);
    return {
      first,
      last,
      dates,
      side:
        index < ownAt
          ? "previous"
          : index >= ownAt + own.length
            ? "next"
            : null,
      shown: index >= from && index < from + size,
    };
  });
  const days: BoardDay[] = strip
    .filter((week) => week.shown)
    .flatMap((week, position) =>
      week.dates.map((date, i): BoardDay => {
        const day = parseLocalDate(date);
        const inRange = date >= start && date <= end;
        return {
          date,
          weekday: day.ok ? localWeekday(day.value) : 0,
          inRange,
          startsWeek: position > 0 && i === 0,
          week: week.side === null ? strip.indexOf(week) - ownAt + 1 : null,
          side: inRange
            ? null
            : date < start
              ? covers(neighbors.previous, date, date)
                ? "previous"
                : null
              : covers(neighbors.next, date, date)
                ? "next"
                : null,
        };
      }),
    );
  return { weeks: strip, from, size, reached, days };
}
