import { groupBy } from "../lib/grouping";
import {
  dayTitle,
  monthDay,
  rangeWithYear,
  shortMonths,
  weekdayOffset,
} from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import { localDateOrdinal, moveDate, parseLocalDate } from "../lib/localDate";
import { PERIOD_WEEKS, type PeriodWeeks } from "../lib/periods";
import type { SavedShiftCount, Schedule } from "../lib/schedules";
import { plural } from "../lib/text";

/** Days are counted from 0001-01-01, so positions are plain subtraction. */
export function dayNumber(date: string) {
  const parsed = parseLocalDate(date);
  return parsed.ok ? localDateOrdinal(parsed.value) : NaN;
}
const dateOfDay = (day: number) => moveDate("0001-01-01", day);

/** "Dec 20" */
export function shortDate(date: string) {
  return monthDay(date, "Invalid date");
}

export interface Period {
  readonly start: string;
  readonly end: string;
}

const shortPeriod = ({ start, end }: Period) =>
  start === end ? shortDate(start) : `${shortDate(start)} – ${shortDate(end)}`;

/** Omit the year only when both dates belong to the same one. */
export const periodLabel = (period: Period) =>
  period.start.slice(0, 4) === period.end.slice(0, 4)
    ? shortPeriod(period)
    : periodLabelWithYear(period);

/** "Dec 20, 2026 – Jan 2, 2027", or one year when both dates share it. */
export function periodLabelWithYear({ start, end }: Period) {
  return rangeWithYear(start, end, shortDate);
}

type WithDates = Pick<Schedule, "start_date" | "end_date">;

export const periodOf = (schedule: WithDates): Period => ({
  start: schedule.start_date,
  end: schedule.end_date,
});

/** The generator names a schedule after its dates. Say only other names. */
export function ownName(schedule: WithDates & Pick<Schedule, "name">) {
  const { name, start_date, end_date } = schedule;
  return name === `${start_date} to ${end_date}` ||
    name === shortPeriod(periodOf(schedule)) ||
    name === periodLabelWithYear(periodOf(schedule))
    ? null
    : name;
}

/** "Winter · Dec 20, 2026 – Jan 2, 2027 · Archived" */
export const planLabel = (
  plan: WithDates & Pick<Schedule, "name" | "archived_at">,
) =>
  [
    ownName(plan),
    periodLabelWithYear(periodOf(plan)),
    plan.archived_at && "Archived",
  ]
    .filter(Boolean)
    .join(" · ");

// ---------- The months on screen ----------

const WINDOW_MONTHS = 7;
/** One month stays on screen when the axis moves. */
const WINDOW_STEP = WINDOW_MONTHS - 1;
const FIRST_MONTH = "0001-01";
const LAST_WINDOW = "9999-06";
const LAST_DAY = dayNumber("9999-12-31");

export function adjacentWindow(from: string, direction: -1 | 1) {
  if (direction < 0 && from <= FIRST_MONTH) return null;
  if (direction > 0 && from >= LAST_WINDOW) return null;
  const next = moveMonth(from, direction * WINDOW_STEP);
  if (next < FIRST_MONTH) return FIRST_MONTH;
  return next.length > 7 || next > LAST_WINDOW ? LAST_WINDOW : next;
}

export interface Axis {
  /** First month, as YYYY-MM. */
  readonly from: string;
  readonly start: number;
  /** The day after the last month. */
  readonly end: number;
  readonly months: readonly {
    readonly key: string;
    readonly label: string;
    /** Written beside the first month of a year. */
    readonly year: number | null;
    readonly start: number;
  }[];
  readonly label: string;
}

export function moveMonth(month: string, by: number) {
  const index =
    Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** "Dec", for a month as YYYY-MM or any date in it. */
export const monthName = (month: string) =>
  shortMonths[Number(month.slice(5, 7)) - 1] ?? "";

/** Null when `from` is not a month, or the window leaves the calendar. */
export function axisFrom(from: string): Axis | null {
  if (!/^[0-9]{4}-[0-9]{2}$/.test(from)) return null;
  const keys = Array.from({ length: WINDOW_MONTHS }, (_, i) =>
    moveMonth(from, i),
  );
  const months = keys.map((key) => ({
    key,
    label: monthName(key),
    year: key.endsWith("-01") ? Number(key.slice(0, 4)) : null,
    start: dayNumber(`${key}-01`),
  }));
  const start = dayNumber(`${from}-01`);
  const end =
    from === LAST_WINDOW
      ? LAST_DAY + 1
      : dayNumber(`${moveMonth(from, WINDOW_MONTHS)}-01`);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  const last = keys[keys.length - 1]!;
  const years = [Number(from.slice(0, 4)), Number(last.slice(0, 4))];
  return {
    from,
    start,
    end,
    months,
    label:
      years[0] === years[1]
        ? `${monthName(from)} – ${monthName(last)} ${years[1]}`
        : `${monthName(from)} ${years[0]} – ${monthName(last)} ${years[1]}`,
  };
}

/** Percent from the left edge of the axis. */
export const place = (axis: Axis, day: number) =>
  ((day - axis.start) / (axis.end - axis.start)) * 100;

/** Left edge and width in percent, cut to the axis; null when outside it.
 * `until` is the day after the last one. */
export function span(axis: Axis, from: number, until: number) {
  const start = Math.max(from, axis.start);
  const end = Math.min(until, axis.end);
  if (!(end > start)) return null;
  return {
    left: `${place(axis, start)}%`,
    width: `${place(axis, end) - place(axis, start)}%`,
  };
}

/** The first month to show: this month, or an earlier one that still holds
 * the start or publish target of a schedule that hasn't ended. */
export function usualMonth(
  schedules: readonly Schedule[],
  lead: number | null,
  today: string,
) {
  const earliest = `${moveMonth(today.slice(0, 7), -2)}-01`;
  let first = today;
  for (const s of schedules) {
    if (s.archived_at || s.end_date < today) continue;
    const from =
      (lead !== null && !s.published_on && moveDate(s.start_date, -lead)) ||
      s.start_date;
    if (from < first) first = from;
  }
  const month = (first < earliest ? earliest : first).slice(0, 7);
  return month > LAST_WINDOW ? LAST_WINDOW : month;
}

// ---------- Periods with no schedule yet ----------

/** The usual length of the newest schedules, as a length the app offers. */
export function habitWeeks(schedules: readonly Schedule[]): PeriodWeeks {
  const seen = new Set<string>();
  const counts = new Map<PeriodWeeks, number>();
  const newest = [...schedules].sort((a, b) =>
    b.start_date.localeCompare(a.start_date),
  );
  for (const s of newest) {
    // Several drafts for the same dates are one habit, not several.
    const key = s.start_date + s.end_date;
    if (seen.has(key)) continue;
    seen.add(key);
    const weeks = (dayNumber(s.end_date) - dayNumber(s.start_date) + 1) / 7;
    let nearest: PeriodWeeks = 4;
    for (const choice of PERIOD_WEEKS)
      if (Math.abs(choice - weeks) < Math.abs(nearest - weeks))
        nearest = choice;
    counts.set(nearest, (counts.get(nearest) ?? 0) + 1);
    if (seen.size === 5) break;
  }
  // Insertion order is newest first, so the newest length wins a tie.
  let habit: PeriodWeeks = 4;
  let most = 0;
  for (const [weeks, count] of counts)
    if (count > most) {
      habit = weeks;
      most = count;
    }
  return habit;
}

export interface OpenPeriod extends Period {
  /** A schedule comes after it, so its end is fixed. */
  readonly gap: boolean;
}

/** The first open period, plus any that reach the requested timeline. */
export function openPeriods(
  schedules: readonly Schedule[],
  today: string,
  weeks: PeriodWeeks,
  weekStart: Weekday,
  axis?: Pick<Axis, "start" | "end">,
): OpenPeriod[] {
  const now = dayNumber(today);
  const covered: { start: number; end: number }[] = [];
  for (const s of schedules
    .filter((s) => !s.archived_at)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))) {
    const start = dayNumber(s.start_date);
    const end = dayNumber(s.end_date);
    const last = covered[covered.length - 1];
    if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
    else covered.push({ start, end });
  }
  const periods: OpenPeriod[] = [];
  function fill(from: number, to: number) {
    // Keep the weekday the earlier schedules ended on.
    let start = from < now ? from + Math.ceil((now - from) / 7) * 7 : from;
    const length = weeks * 7;
    while (start <= to && start <= LAST_DAY) {
      if (periods.length) {
        if (!axis || start >= axis.end || to < axis.start) return;
        // Jump directly to the first visible period, preserving the cadence.
        if (start < axis.start)
          start += Math.floor((axis.start - start) / length) * length;
      }
      const end = Math.min(start + length - 1, to, LAST_DAY);
      periods.push({
        start: dateOfDay(start),
        end: dateOfDay(end),
        gap: to !== Infinity,
      });
      start = end + 1;
    }
  }
  if (covered.length === 0) {
    const day = parseLocalDate(today);
    if (day.ok)
      fill(now + ((7 - weekdayOffset(day.value, weekStart)) % 7), Infinity);
  }
  const first = covered[0]?.start ?? now;
  // Whole weeks that end where the first schedule starts.
  fill(first - Math.max(0, Math.floor((first - now) / 7)) * 7, first - 1);
  for (const [i, part] of covered.entries()) {
    if (periods.length && (!axis || part.end >= axis.end)) break;
    const next = covered[i + 1];
    fill(part.end + 1, next ? next.start - 1 : Infinity);
  }
  return periods;
}

/** Where a new schedule opens with these dates filled in. */
export const startHref = ({ start, end }: Period) =>
  `/?open=generate&start=${start}&end=${end}`;

// ---------- Words ----------

/** Publication reminders, from the saved setting. */
export type Reminder =
  | { readonly kind: "loading" | "failed" | "off" }
  | { readonly kind: "on"; readonly lead: number };

export const publishTarget = (start: string, reminder: Reminder) =>
  reminder.kind === "on" ? moveDate(start, -reminder.lead) || null : null;

export interface PublishWords {
  readonly tone: "late" | "plain";
  readonly head: string;
  readonly sub: string;
}

/** Include the year whenever a date is in a different calendar year than today. */
const dayInContext = (date: string, today: string) =>
  date.slice(0, 4) !== today.slice(0, 4)
    ? `${dayTitle(date)}, ${date.slice(0, 4)}`
    : dayTitle(date);

/** When something not yet published should reach staff, or how late it is. */
export function publishWords(
  start: string,
  reminder: Reminder,
  today: string,
): PublishWords {
  const target = publishTarget(start, reminder);
  if (target === null) {
    const away = dayNumber(start) - dayNumber(today);
    return {
      tone: "plain",
      head: `${away < 0 ? "Started" : "Starts"} ${dayInContext(start, today)}`,
      sub:
        reminder.kind === "loading"
          ? "Loading the publish date…"
          : reminder.kind === "failed"
            ? "Publish date not available"
            : away === 0
              ? "Today"
              : away < 0
                ? `${plural(-away, "day")} ago`
                : `${plural(away, "day")} to go`,
    };
  }
  const left = dayNumber(target) - dayNumber(today);
  if (left < 0)
    return {
      tone: "late",
      head: `${plural(-left, "day")} late`,
      sub: `Target was ${target.slice(0, 4) !== today.slice(0, 4) ? `${shortDate(target)}, ${target.slice(0, 4)}` : shortDate(target)}`,
    };
  return {
    tone: "plain",
    head:
      left === 0
        ? "Publish today"
        : `Publish by ${dayInContext(target, today)}`,
    sub: left === 0 ? "Due today" : `${plural(left, "day")} to go`,
  };
}

export function scheduleWords(
  schedule: Schedule,
  reminder: Reminder,
  today: string,
): PublishWords {
  const { published_on, start_date, end_date } = schedule;
  if (published_on) {
    const notice = dayNumber(start_date) - dayNumber(published_on);
    return {
      tone: "plain",
      head: `Published ${dayInContext(published_on, today)}`,
      sub:
        notice === 0
          ? "On the start day"
          : notice > 0
            ? `${plural(notice, "day")} before the start`
            : `${plural(-notice, "day")} after the start`,
    };
  }
  // Nothing is still due once the last day has passed.
  if (end_date < today)
    return {
      tone: "plain",
      head: `Ended ${dayInContext(end_date, today)}`,
      sub:
        schedule.status === "draft"
          ? "Still a draft"
          : "No publish date recorded",
    };
  return publishWords(start_date, reminder, today);
}

export type ShiftCount = Pick<SavedShiftCount, "open" | "total">;

/** "Draft, 5 open", "Final, not published". */
export function stateWords(schedule: Schedule, count: ShiftCount | undefined) {
  const parts = [
    schedule.status === "draft"
      ? "Draft"
      : schedule.published_on
        ? "Published"
        : "Final, not published",
  ];
  if (count?.total === 0) parts.push("no shifts");
  else if (count && count.open > 0) parts.push(`${count.open} open`);
  else if (count && schedule.status === "draft") parts.push("all filled");
  return parts.join(", ");
}

function byPeriod(schedules: readonly Schedule[]) {
  return groupBy(
    schedules,
    (plan) => plan.start_date + "/" + plan.end_date,
  ).values();
}

/** Index comparable drafts by id. Members share their date group's array,
 * in the same order as the picker. A lone draft has no entry. */
export function draftGroups(schedules: readonly Schedule[]) {
  const drafts = schedules.filter(
    (plan) => !plan.archived_at && plan.status === "draft",
  );
  const groups = new Map<string, readonly Schedule[]>();
  for (const group of byPeriod(drafts))
    if (group.length > 1) for (const plan of group) groups.set(plan.id, group);
  return groups;
}

function overlapLabel(same: number, count: number, other?: WithDates) {
  const parts: string[] = [];
  if (same > 0) parts.push(`Same dates as ${plural(same, "other")}`);
  if (count === 1 && other)
    parts.push(`Overlaps ${periodLabel(periodOf(other))}`);
  else if (count > 1) parts.push(`Overlaps ${plural(count, "schedule")}`);
  return parts.join(". ") || null;
}

/** Describe the proposed dates. Look for overlaps and the closest previous
 * schedule in the same pass, without sorting every time the draft changes. */
export function startReason(
  { start, end }: Period,
  others: readonly Schedule[],
  today: string,
): string {
  let same = 0,
    count = 0;
  let other: Schedule | undefined;
  let previous: Schedule | undefined;
  let later = false;
  for (const schedule of others) {
    if (schedule.archived_at) continue;
    if (schedule.start_date > end) later = true;
    else if (schedule.end_date < start) {
      if (!previous || schedule.end_date > previous.end_date)
        previous = schedule;
    } else if (schedule.start_date === start && schedule.end_date === end)
      same++;
    else {
      count++;
      other = schedule;
    }
  }
  const overlap = overlapLabel(same, count, other);
  if (overlap) return overlap;
  if (end < today) return "These dates have passed";
  if (start < today) return "Starts before today";
  if (!previous) return later ? "" : "Your first schedule";
  const gap = dayNumber(start) - dayNumber(previous.end_date) - 1;
  if (!gap && !later) return "Starts the day after your last schedule";
  const label = periodLabelWithYear(periodOf(previous));
  return gap
    ? `Leaves ${plural(gap, "day")} open after ${label}`
    : `Starts the day after ${label}`;
}

/** Timeline rows compare against every active schedule, even off screen.
 * Count starts through each end, then subtract ends before each start.
 * Group exact copies so a large set of alternatives costs one lookup. */
export function timelineOverlaps(active: readonly Schedule[]) {
  const starts = [...byPeriod(active)].sort((a, b) =>
    a[0]!.start_date.localeCompare(b[0]!.start_date),
  );
  const ends = [...starts].sort((a, b) =>
    a[0]!.end_date.localeCompare(b[0]!.end_date),
  );
  const through = new Map<string, number>();
  let started = 0,
    i = 0;
  for (const group of ends) {
    const last = group[0]!.end_date;
    while (i < starts.length && starts[i]![0]!.start_date <= last)
      started += starts[i++]!.length;
    through.set(last, started);
  }
  const labels = new Map<string, string>();
  let ended = 0,
    j = 0;
  let latest: Schedule | undefined;
  for (const [index, group] of starts.entries()) {
    const plan = group[0]!;
    while (j < ends.length && ends[j]![0]!.end_date < plan.start_date)
      ended += ends[j++]!.length;
    const count = through.get(plan.end_date)! - ended - group.length;
    // A sole overlap either started earlier and still runs, or starts next.
    const other =
      latest && latest.end_date >= plan.start_date
        ? latest
        : starts[index + 1]?.[0];
    const label = overlapLabel(group.length - 1, count, other);
    if (label) for (const s of group) labels.set(s.id, label);
    if (!latest || latest.end_date < plan.end_date) latest = plan;
  }
  return labels;
}

// ---------- Holidays ----------

/** One star on the axis: a holiday, or a few that fall close together. */
export interface HolidayMark {
  readonly day: number;
  readonly label: string;
  readonly count?: number;
}

export interface PlacedHolidayMark extends HolidayMark {
  /** Left offset in percent of the track width, clamped within [0, 100]. */
  readonly leftPct: number;
}

/** Stars this close together would print on top of each other. */
const STAR_DAYS = 7;

/** The timeline passes each subset in chronological order. */
export function holidayMarks(holidays: Iterable<HolidayMark>): HolidayMark[] {
  const groups: HolidayMark[][] = [];
  for (const holiday of holidays) {
    const group = groups[groups.length - 1];
    if (group && holiday.day - group[0]!.day <= STAR_DAYS) group.push(holiday);
    else groups.push([holiday]);
  }
  return groups.map((group) => ({
    day: (group[0]!.day + group[group.length - 1]!.day) / 2,
    label: group.map((holiday) => holiday.label).join(", "),
    count: group.length,
  }));
}

function holidayMarkerWidth(count: number): number {
  if (count <= 1) return 20;
  return count >= 10 ? 44 : 38;
}

/**
 * Places holiday markers along the rendered axis track width, iteratively
 * merging adjacent markers whose clamped horizontal boxes would overlap or
 * come closer than `minGapPx`. Retains every holiday name and accurate midpoint.
 */
export function placeHolidayMarks(
  holidays: readonly HolidayMark[],
  axis: Axis,
  trackWidthPx: number,
  minGapPx = 4,
): readonly PlacedHolidayMark[] {
  if (holidays.length === 0) return [];
  const width = Math.max(trackWidthPx, 1);
  const groups: HolidayMark[][] = holidays.map((holiday) => [holiday]);

  const measure = (group: readonly HolidayMark[]) => {
    const day = (group[0]!.day + group[group.length - 1]!.day) / 2;
    const rawCenter = (place(axis, day + 0.5) / 100) * width;
    const markerW = Math.min(width, holidayMarkerWidth(group.length));
    const left = Math.max(
      0,
      Math.min(width - markerW, rawCenter - markerW / 2),
    );
    return { day, left, right: left + markerW };
  };

  while (groups.length > 1) {
    const boxes = groups.map(measure);
    let mergeIndex = -1;
    let worstOverlap = 0;
    for (let i = 0; i < boxes.length - 1; i++) {
      const overlap = boxes[i]!.right + minGapPx - boxes[i + 1]!.left;
      if (overlap > worstOverlap) {
        worstOverlap = overlap;
        mergeIndex = i;
      }
    }
    if (mergeIndex < 0) break;
    groups.splice(mergeIndex, 2, [
      ...groups[mergeIndex]!,
      ...groups[mergeIndex + 1]!,
    ]);
  }

  return groups.map((group) => {
    const box = measure(group);
    return {
      day: box.day,
      label: group.map((holiday) => holiday.label).join(", "),
      count: group.length,
      leftPct: (box.left / width) * 100,
    };
  });
}
