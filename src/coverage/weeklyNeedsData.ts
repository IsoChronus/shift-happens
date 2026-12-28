import { appendToGroup, groupBy } from "../lib/grouping";
import { shortWeekdays, sundayFirst, weekdayLabels } from "../lib/calendar";
import type { Employee, TimeOfDay } from "../lib/employees";
import type { Weekday } from "../lib/ipc";
import {
  coverageItemData,
  type CoverageItem,
  type CoverageItemData,
  type CoverageTemplate,
  type Position,
} from "../lib/positionsCoverage";
import { isActive } from "../lib/records";
import { accumulateCoverage, addShiftToCycle } from "../lib/shiftTime";
import {
  positionHeadings,
  restrictionTargetLabels,
  type ShiftTemplate,
} from "../lib/shiftTemplates";
import { staffNameKey } from "../lib/staffLabels";
import { shiftGroup } from "../lib/timeOfDay";

const DAY = 1440;
/** The most people one shift can ask for on one day. */
export const MAX_NEEDED = 100;
/** Digits typed this close together, in milliseconds, make one number. */
export const TYPING_GAP_MS = 1500;

/** Some people on one shift. Offsets count days after the day of the cell. */
export interface NeedLine {
  readonly shiftId: string;
  readonly start: number;
  readonly end: number;
  readonly count: number;
}

/** One position on one day of the normal week. */
export interface Cell {
  readonly day: Weekday;
  readonly positionId: string;
}

/** One position on one column of any plan matrix (weekday or holiday/alternative plan). */
export interface PlanMatrixCell {
  readonly columnId: string;
  readonly positionId: string;
}

export const planCellKey = ({ columnId, positionId }: PlanMatrixCell) =>
  `${columnId}|${positionId}`;

export const cellKey = ({ day, positionId }: Cell) => `${day}|${positionId}`;
export function cellOf(key: string): Cell {
  const split = key.indexOf("|");
  return {
    day: key.slice(0, split) as Weekday,
    positionId: key.slice(split + 1),
  };
}

/** What one weekday's default plan asks for, as last read. */
export interface DayPlan {
  readonly template: CoverageTemplate;
  readonly items: readonly CoverageItem[];
  /** Why the shifts couldn't be read, or "". */
  readonly error: string;
}
export type WeekPlans = Readonly<Record<Weekday, DayPlan | null>>;

/** A changed cell, bound to the coverage template it was edited against. */
export interface CellEdit {
  readonly templateId: string;
  readonly lines: readonly NeedLine[];
  readonly base: string;
}
export type Edits = ReadonlyMap<string, CellEdit>;

/** Resolve names before filtering so a saved item and its picker agree. */
export function coveragePositions(rows: readonly Position[]) {
  const { labels, titles } = positionHeadings(rows);
  const options = restrictionTargetLabels(rows);
  return rows.map((row) => ({
    ...row,
    columnLabel: labels.get(row.id)!,
    columnTitle: titles.get(row.id)!,
    optionLabel: options.get(row.id)!,
  }));
}

export function coverageShifts(rows: readonly ShiftTemplate[]) {
  const options = restrictionTargetLabels(rows, true);
  // A short code can also equal another shift's expanded label.
  const optionKeys = new Set([...options.values()].map(staffNameKey));
  const shortKey = (s: ShiftTemplate) =>
    staffNameKey(s.display_label ?? s.name);
  const columns = groupBy(rows, shortKey);
  const clocks = groupBy(rows, shiftClock);
  return rows.map((row) => {
    const optionLabel = options.get(row.id)!;
    const key = shortKey(row);
    const hours = shiftClock(row);
    return {
      ...row,
      optionLabel,
      columnLabel:
        columns.get(key)!.length > 1 || optionKeys.has(key)
          ? optionLabel
          : (row.display_label ?? row.name),
      clockLabel: clocks.get(hours)!.length > 1 ? optionLabel : hours,
    };
  });
}

export type CoveragePosition = ReturnType<typeof coveragePositions>[number];
export type CoverageShift = ReturnType<typeof coverageShifts>[number];
export type ShiftsById = ReadonlyMap<string, CoverageShift>;

export const lineKey = (line: Omit<NeedLine, "count">) =>
  `${line.shiftId}|${line.start}|${line.end}`;

const itemLine = (item: CoverageItem): NeedLine => ({
  shiftId: item.shift_template_id,
  start: item.actual_start_day_offset,
  end: item.actual_end_day_offset,
  count: item.required_count,
});

/** Saved lines by cell. A cell with nothing in it has no entry. */
export function savedLines(week: WeekPlans) {
  const cells = new Map<string, NeedLine[]>();
  for (const day of sundayFirst)
    for (const item of week[day]?.items ?? []) {
      const key = cellKey({ day, positionId: item.shift_position_id });
      appendToGroup(cells, key, itemLine(item));
    }
  return cells;
}

/** The same text for the same shifts and numbers, in any order. */
export const fingerprint = (lines: readonly NeedLine[]) =>
  lines
    .map((line) => `${lineKey(line)}|${line.count}`)
    .sort()
    .join(";");

export const cellTotal = (lines: readonly NeedLine[]) =>
  lines.reduce((sum, line) => sum + line.count, 0);

/** The line most people are on. */
export const mainLine = (lines: readonly NeedLine[]) =>
  lines.reduce<NeedLine | null>(
    (main, line) => (main && main.count >= line.count ? main : line),
    null,
  );

/**
 * The same cell with another total. The main shift takes the difference; the
 * other shifts give people up only once it has none left.
 */
export function withTotal(
  lines: readonly NeedLine[],
  total: number,
  usual: NeedLine | null,
): readonly NeedLine[] | null {
  const main = mainLine(lines);
  if (!main) {
    if (total === 0) return [];
    return usual ? [{ ...usual, count: total }] : null;
  }
  let excess = cellTotal(lines) - total;
  const next = lines.map((line) => {
    if (line !== main) return line;
    const count = Math.max(0, line.count - excess);
    excess -= line.count - count;
    return { ...line, count };
  });
  for (let i = next.length - 1; excess > 0 && i >= 0; i--) {
    const line = next[i]!;
    const taken = Math.min(line.count, excess);
    next[i] = { ...line, count: line.count - taken };
    excess -= taken;
  }
  return next.filter((line) => line.count > 0);
}

/**
 * The shifts a new number is worked out from. A cell that only had its number
 * changed starts from its saved shifts, so that taking someone away and adding
 * them again ends where it began.
 */
export function mixOf(
  lines: readonly NeedLine[],
  saved: readonly NeedLine[],
): readonly NeedLine[] {
  const same = withTotal(saved, cellTotal(lines), null);
  return same && fingerprint(same) === fingerprint(lines) ? saved : lines;
}

const isWeekend = (day: Weekday) => day === "saturday" || day === "sunday";

/**
 * The shift a position gets when an empty cell gets a number: the one saved
 * there, or else the one it uses most on the same kind of day.
 */
export function usualLine(
  { day, positionId }: Cell,
  saved: ReadonlyMap<string, readonly NeedLine[]>,
  current: ReadonlyMap<string, readonly NeedLine[]>,
  shifts: ShiftsById,
): NeedLine | null {
  const usable = (line: NeedLine) => {
    const shift = shifts.get(line.shiftId);
    return shift !== undefined && isActive(shift);
  };
  const here = mainLine(
    (saved.get(cellKey({ day, positionId })) ?? []).filter(usable),
  );
  if (here) return here;
  const days = sundayFirst.filter((other) => other !== day);
  for (const sameKind of [true, false]) {
    const found = new Map<string, { line: NeedLine; days: number }>();
    for (const other of days) {
      if ((isWeekend(other) === isWeekend(day)) !== sameKind) continue;
      const key = cellKey({ day: other, positionId });
      const line = mainLine(
        (current.get(key) ?? saved.get(key) ?? []).filter(usable),
      );
      if (!line) continue;
      const entry = found.get(lineKey(line));
      if (entry) entry.days += 1;
      else found.set(lineKey(line), { line, days: 1 });
    }
    let best: { line: NeedLine; days: number } | null = null;
    for (const entry of found.values())
      if (!best || entry.days > best.days) best = entry;
    if (best) return best.line;
  }
  return null;
}

/** A stored clock time as "0645". */
export const clock = (time: string) => time.replace(":", "");
const minuteOf = (time: string) => {
  const digits = clock(time);
  return Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4));
};
const shiftClock = (shift: ShiftTemplate) =>
  `${clock(shift.start_time)}–${clock(shift.end_time)}`;
export const withShiftDay = (label: string, start: number) =>
  start ? label + " next day" : label;
export const coverageClock = (
  shift: CoverageShift | undefined,
  start: number,
) => (shift ? withShiftDay(shift.clockLabel, start) : "shift unavailable");
export const shiftTimeOfDay = (
  shift: ShiftTemplate | undefined,
): TimeOfDay | null => (shift ? shiftGroup(shift) : null);

export function cellHours(lines: readonly NeedLine[], shifts: ShiftsById) {
  return lines
    .map((line) => {
      const hours = coverageClock(shifts.get(line.shiftId), line.start);
      return lines.length > 1 ? `${line.count} on ${hours}` : hours;
    })
    .join(", ");
}

const joined = (words: readonly string[]) =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** "Sat and Sun", or "Mon to Fri" for three or more days in a row. */
export function dayList(days: readonly Weekday[]) {
  const order = (day: Weekday) => (sundayFirst.indexOf(day) + 6) % 7;
  const sorted = [...days].sort((a, b) => order(a) - order(b));
  const names = sorted.map((day) => shortWeekdays[sundayFirst.indexOf(day)]!);
  const run =
    sorted.length > 2 &&
    sorted.every((day, i) => order(day) === order(sorted[0]!) + i);
  return run ? `${names[0]} to ${names.at(-1)}` : joined(names);
}

/**
 * The hours a position works: those of most of its days, then the days that
 * differ. "1900–0700, Sat and Sun from 1930, Wed from 0015".
 */
export function hoursNote(
  linesOn: (day: Weekday) => readonly NeedLine[],
  shifts: ShiftsById,
): string {
  const groups = new Map<
    string,
    { lines: readonly NeedLine[]; days: Weekday[] }
  >();
  for (const day of sundayFirst) {
    const lines = linesOn(day);
    if (!lines.length) continue;
    const key = lines.map(lineKey).sort().join(";");
    const group = groups.get(key);
    if (group) group.days.push(day);
    else groups.set(key, { lines, days: [day] });
  }
  const [base, ...others] = [...groups.values()].sort(
    (a, b) => b.days.length - a.days.length,
  );
  if (!base) return "Not in the normal week";
  const times = (lines: readonly NeedLine[]) =>
    joined([
      ...new Set(
        lines.map((line) =>
          coverageClock(shifts.get(line.shiftId), line.start),
        ),
      ),
    ]);
  const only = (lines: readonly NeedLine[]) =>
    lines.length === 1 ? shifts.get(lines[0]!.shiftId) : undefined;
  const usual = only(base.lines);
  const exceptions = others.map(({ lines, days }) => {
    const shift = only(lines);
    if (!shift || !usual || lines[0]?.start !== base.lines[0]?.start)
      return `${dayList(days)} ${times(lines)}`;
    // Two shifts can have the same clock times and differ in name only.
    // Only abbreviate to "from HHMM" when the clock alone identifies the shift.
    if (
      shift.end_time === usual.end_time &&
      shift.clockLabel === shiftClock(shift)
    )
      return shift.start_time === usual.start_time
        ? `${dayList(days)} ${shift.columnLabel}`
        : `${dayList(days)} from ${clock(shift.start_time)}`;
    return `${dayList(days)} ${times(lines)}`;
  });
  return [times(base.lines), ...exceptions].join(", ");
}

const WEEK = 7 * DAY;
const PROFILE_START = 7 * 60;

/** Headcount on the repeating civil week, including the part of Saturday
 * night that continues on Sunday. Both views use the saved day offsets. */
export function peopleAtWork(
  cells: Iterable<{ day: Weekday; lines: readonly NeedLine[] }>,
  shifts: ShiftsById,
) {
  const categories = {
    day: new Int32Array(WEEK),
    evening: new Int32Array(WEEK),
    night: new Int32Array(WEEK),
  };
  for (const { day, lines } of cells) {
    const midnight = sundayFirst.indexOf(day) * DAY;
    for (const line of lines) {
      const shift = shifts.get(line.shiftId);
      if (!shift) continue;
      const start = midnight + line.start * DAY + minuteOf(shift.start_time);
      const end = midnight + line.end * DAY + minuteOf(shift.end_time);
      addShiftToCycle(categories[shiftGroup(shift)], start, end, line.count);
    }
  }
  for (const counts of Object.values(categories)) accumulateCoverage(counts);
  return categories;
}

export type WeeklyStaffing = ReturnType<typeof peopleAtWork>;

const round1 = (value: number) => Math.round(value * 10) / 10;

/**
 * Sample every minute of each hour so mid-hour gaps (such as 1430–1500) are
 * never hidden, while keeping rounded day/evening/night components reconciled
 * with each hour's displayed average total.
 */
export function hourlyStaffing(work: WeeklyStaffing, days: readonly Weekday[]) {
  const divisor = Math.max(1, days.length) * 60;
  const buckets = Array.from({ length: 24 }, (_, slot) => {
    const hour = PROFILE_START / 60 + slot;
    let sumDay = 0;
    let sumEve = 0;
    let sumNight = 0;
    let minTotal = days.length > 0 ? Infinity : 0;
    let peakTotal = 0;
    for (const day of days) {
      const base = sundayFirst.indexOf(day) * DAY + hour * 60;
      for (let m = 0; m < 60; m++) {
        const at = (base + m) % WEEK;
        const d = work.day[at]!;
        const e = work.evening[at]!;
        const n = work.night[at]!;
        const t = d + e + n;
        sumDay += d;
        sumEve += e;
        sumNight += n;
        if (t < minTotal) minTotal = t;
        if (t > peakTotal) peakTotal = t;
      }
    }
    const day = round1(sumDay / divisor);
    const evening = round1(sumEve / divisor);
    const night = round1(sumNight / divisor);
    const total = round1(day + evening + night);
    return {
      hour: hour % 24,
      day,
      evening,
      night,
      total,
      minTotal: Number.isFinite(minTotal) ? minTotal : 0,
      peakTotal,
    };
  });
  const min = Math.min(...buckets.map((bucket) => bucket.minTotal));
  const peak = Math.max(...buckets.map((bucket) => bucket.peakTotal));
  return { buckets, min, peak };
}

export interface Stretch {
  /** Minutes from the start of the profile. */
  readonly from: number;
  readonly to: number;
  readonly people: number;
}

/** The chart's 0700–0700 window, including every change between hours. */
export function dayProfile(
  week: WeeklyStaffing,
  day: Weekday,
): readonly Stretch[] {
  const first = sundayFirst.indexOf(day) * DAY + PROFILE_START;
  const at = (minute: number) => {
    const i = (first + minute) % WEEK;
    return week.day[i]! + week.evening[i]! + week.night[i]!;
  };
  const stretches: Stretch[] = [];
  let from = 0;
  let people = at(0);
  for (let to = 1; to < DAY; to++) {
    const next = at(to);
    if (next === people) continue;
    stretches.push({ from, to, people });
    from = to;
    people = next;
  }
  stretches.push({ from, to: DAY, people });
  return stretches;
}

/** Clock time of a minute in a day's profile. */
export function profileClock(minute: number) {
  const time = (minute + PROFILE_START) % DAY;
  return `${String(Math.floor(time / 60)).padStart(2, "0")}${String(time % 60).padStart(2, "0")}`;
}

/** What everyone's weekly minimum adds up to. */
export function minimumsTotal(employees: readonly Employee[]) {
  let minutes = 0;
  let people = 0;
  let countedInShifts = 0;
  for (const person of employees) {
    const weeks = person.minimum_period === "two_week" ? 2 : 1;
    if (person.minimum_period === "none") continue;
    if (person.minimum_paid_minutes) {
      minutes += person.minimum_paid_minutes / weeks;
      people += 1;
    } else if (person.minimum_assignment_count) countedInShifts += 1;
  }
  return { minutes, people, countedInShifts };
}

export type SaveStep =
  | {
      readonly kind: "create";
      readonly key: string;
      readonly data: CoverageItemData;
    }
  | {
      readonly kind: "update";
      readonly key: string;
      readonly row: CoverageItem;
      readonly data: CoverageItemData;
    }
  | {
      readonly kind: "archive";
      readonly key: string;
      readonly row: CoverageItem;
    };

/**
 * The writes that turn the saved cells into the changed ones. Removals come
 * last, because a day has to keep at least one shift at every moment.
 */
export function saveSteps(
  week: WeekPlans,
  changed: Edits,
  positions: ReadonlyMap<string, Position>,
): readonly SaveStep[] {
  const steps: SaveStep[] = [];
  const removals: SaveStep[] = [];
  const originals = new Map<string, CoverageItem[]>();
  for (const day of sundayFirst) {
    for (const item of week[day]?.items ?? []) {
      const key = cellKey({ day, positionId: item.shift_position_id });
      if (!changed.has(key)) continue;
      appendToGroup(originals, key, item);
    }
  }
  for (const [key, { templateId, lines }] of changed) {
    const { day, positionId } = cellOf(key);
    const plan = week[day];
    if (!plan || plan.template.id !== templateId) continue;
    const wanted = new Map(lines.map((line) => [lineKey(line), line]));
    const spare: CoverageItem[] = [];
    for (const item of originals.get(key) ?? []) {
      const line = itemLine(item);
      const match = wanted.get(lineKey(line));
      wanted.delete(lineKey(line));
      if (!match) spare.push(item);
      else if (match.count !== line.count)
        steps.push({
          kind: "update",
          key,
          row: item,
          data: { ...coverageItemData(item), required_count: match.count },
        });
    }
    let reused = 0;
    for (const line of wanted.values()) {
      const change = {
        shift_template_id: line.shiftId,
        required_count: line.count,
        actual_start_day_offset: line.start,
        actual_end_day_offset: line.end,
      };
      // A swapped shift keeps its record, and with it the note and label.
      const row = spare[reused++];
      if (row)
        steps.push({
          kind: "update",
          key,
          row,
          data: { ...coverageItemData(row), ...change },
        });
      else
        steps.push({
          kind: "create",
          key,
          data: {
            ...change,
            coverage_template_id: plan.template.id,
            shift_position_id: positionId,
            display_label: null,
            sort_order: positions.get(positionId)?.sort_order ?? 0,
            active_status: "active",
            notes: null,
          },
        });
    }
    for (const row of spare.slice(reused))
      removals.push({ kind: "archive", key, row });
  }
  return [...steps, ...removals];
}

export const positionName = (position: CoveragePosition | undefined) =>
  position?.columnTitle ?? "Unknown position";

/** "T3 on Monday". */
export function cellName(
  key: string,
  positions: ReadonlyMap<string, CoveragePosition>,
) {
  const { day, positionId } = cellOf(key);
  return `${positionName(positions.get(positionId))} on ${weekdayLabels[day]}`;
}
