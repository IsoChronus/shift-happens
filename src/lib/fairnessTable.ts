import { appendToGroup } from "./grouping";
import {
  assignmentsInRange,
  employeeLabel,
  isOpen,
  type AssignmentIndex,
} from "./board";
import type { EmploymentType } from "./employees";
import { hoursText } from "./duration";
import { windowDate } from "./localDate";
import { isActive } from "./records";
import type { Assignment } from "./schedules";
import {
  anchoredTwoWeekRange,
  isWeekendOperationalDate,
  paidOnce,
  shiftShare,
  weeklyExcess,
  workweekRange,
  type SchedulingPolicy,
} from "./schedulingPolicy";
import { shortNames } from "./shortNames";
import { plural } from "./text";
import { timeOfDayOf } from "./timeOfDay";

export interface FairnessDay {
  readonly date: string;
  readonly weekend: boolean;
  /** Only shifts from the board’s own schedule can open in its inspector. */
  readonly inRange: boolean;
  /** False when no schedule covers the day, so it is not counted. */
  readonly counted: boolean;
  /** The first day of another schedule. */
  readonly cut: boolean;
}

interface PeriodMinimum {
  readonly weekly: boolean;
  /** False when the minimum is a number of shifts. */
  readonly hours: boolean;
  /** Minutes or shifts for one week or two weeks. */
  readonly required: number;
  /** The share of the minimum that belongs to the counted days. */
  readonly goal: number;
  readonly done: number;
  /** Whole weeks or two-week periods among the counted days. */
  readonly periods: number;
  /** Two-week periods are unknown until Rules says when one starts. */
  readonly noPeriodStart: boolean;
  /** How many of those fall short. Extra hours elsewhere do not make up for it. */
  readonly short: number;
}

export interface FairnessPerson {
  readonly employeeId: string;
  readonly displayName: string;
  readonly employmentType: EmploymentType | null;
  readonly byDate: ReadonlyMap<string, readonly Assignment[]>;
  readonly minutes: number;
  /** True sum of weekly overtime across workweeks in this window (catches 48h/32h splits). */
  readonly overtimeMinutes: number;
  readonly shifts: number;
  readonly minimum: PeriodMinimum | null;
  /** Null when the person cannot work these and has none. */
  readonly weekends: number | null;
  readonly evenings: number | null;
  readonly nights: number | null;
  readonly preferred: { readonly matched: number; readonly of: number } | null;
}

export interface FairnessTable {
  readonly days: readonly FairnessDay[];
  readonly people: readonly FairnessPerson[];
  readonly weekendDays: number;
  /** "1230–1900": the earliest and latest evening start. */
  readonly eveningStarts: string | null;
  readonly nightStaff: number;
}

export type FairnessColumn =
  "name" | "hours" | "weekends" | "evenings" | "nights" | "preferred";

function preferredRatio({
  matched,
  of,
}: NonNullable<FairnessPerson["preferred"]>) {
  return matched / of;
}

export function preferenceLabel(person: FairnessPerson) {
  if (!person.shifts) return "No shifts";
  if (!person.employmentType) return "Preference unavailable";
  const p = person.preferred;
  return p ? shiftShare(p.matched, p.of) : "No preferred time of day";
}

/** Surplus hours in another period cannot make up a missed minimum. */
export const isUnderMinimum = (m: PeriodMinimum | null) =>
  m !== null && m.short > 0;

/**
 * Counts each person's shifts on the given dates, and nothing outside them.
 * Days before and after the schedule count when a neighboring schedule's
 * shifts are given for them.
 */
export function fairnessTable(
  roster: Pick<
    AssignmentIndex,
    "rows" | "byPerson" | "employeesById" | "employeeNames"
  >,
  neighborShifts: readonly Assignment[],
  policy: SchedulingPolicy,
  dates: readonly string[],
  scheduleStart: string,
  scheduleEnd: string,
): FairnessTable {
  const firstDate = dates[0];
  const lastDate = dates.at(-1);
  // Earlier shifts use up the weekly threshold. Either adjacent operational
  // day can also share minutes with the shifts included in that calculation.
  const firstWeek =
    firstDate && workweekRange(firstDate, policy.workweekStart)?.start;
  const payFirst = firstDate && windowDate(firstWeek ?? firstDate, -1);
  const payLast = lastDate && windowDate(lastDate, 1);
  const planOf = new Map<string, string>();
  for (const a of assignmentsInRange(roster.rows, firstDate, lastDate))
    planOf.set(a.schedule_date, a.schedule_id);
  const names = new Map(roster.employeeNames);
  const nearby = new Map<string, Assignment[]>();
  const wanted = new Set(dates);
  for (const a of neighborShifts) {
    if (wanted.has(a.schedule_date)) planOf.set(a.schedule_date, a.schedule_id);
  }
  for (const a of neighborShifts) {
    // Include any neighboring shift inside [payFirst, payLast] so mid-workweek
    // schedule starts accurately count prior-schedule Week 1 OT and overnights.
    if (
      (payFirst && a.schedule_date < payFirst) ||
      (payLast && a.schedule_date > payLast)
    )
      continue;
    const id = a.assigned_employee_id;
    if (isOpen(a) || !id) continue;
    // Hidden dates can reduce shared pay but add no staff or shifts here.
    if (wanted.has(a.schedule_date) && !names.has(id))
      names.set(id, employeeLabel(a));
    appendToGroup(nearby, id, a);
  }
  let plan: string | undefined;
  const days = dates.map((date): FairnessDay => {
    const inRange = date >= scheduleStart && date <= scheduleEnd;
    const next = planOf.get(date);
    const cut = next !== undefined && plan !== undefined && next !== plan;
    plan = next ?? plan;
    return {
      date,
      weekend: isWeekendOperationalDate(date),
      inRange,
      counted: next !== undefined || inRange,
      cut,
    };
  });
  const counted = new Set(days.filter((d) => d.counted).map((d) => d.date));
  // After zooming into a neighboring week the entire current schedule may
  // be outside the selection. Only a selected schedule can share paid time.
  const includeOwn = days.some((d) => d.inRange);
  const weekends = new Set(
    days.filter((d) => d.counted && d.weekend).map((d) => d.date),
  );

  // A minimum is judged only over weeks and two-week periods shown in full.
  const weekByDate = new Map<string, string>();
  const wholePeriods = (length: 7 | 14) => {
    const found = new Map<string, string[]>();
    for (const date of counted) {
      const range =
        length === 7
          ? workweekRange(date, policy.workweekStart)
          : policy.twoWeekAnchorDate
            ? anchoredTwoWeekRange(
                date,
                policy.twoWeekAnchorDate,
                policy.workweekStart,
              )
            : null;
      if (!range) continue;
      if (length === 7) weekByDate.set(date, range.start);
      appendToGroup(found, range.start, date);
    }
    return [...found.values()].filter((group) => group.length === length);
  };
  const weeks = wholePeriods(7);
  const twoWeeks = wholePeriods(14);

  const eveningStarts = new Set<string>();
  let nightStaff = 0;
  const people: FairnessPerson[] = [];
  for (const [employeeId, displayName] of names) {
    const employee = roster.employeesById.get(employeeId);
    const own = includeOwn
      ? assignmentsInRange(
          roster.byPerson.get(employeeId) ?? [],
          payFirst,
          payLast,
        )
      : [];
    const near = nearby.get(employeeId);
    const all = near ? [...own, ...near] : own;
    const byDate = new Map<string, Assignment[]>();
    const minutesOn = new Map<string, number>();
    const minutesByWeek = new Map<string, number>();
    const paidOf = paidOnce(all);
    let paidBefore = 0;
    let minutes = 0;
    let shifts = 0;
    let weekendCount = 0;
    let evenings = 0;
    let nights = 0;
    let matched = 0;
    for (const a of all) {
      const date = a.schedule_date;
      if (!counted.has(date)) {
        if (firstWeek && firstDate && date >= firstWeek && date < firstDate)
          paidBefore += paidOf(a);
        continue;
      }
      appendToGroup(byDate, date, a);
      const paid = paidOf(a);
      minutes += paid;
      minutesOn.set(date, (minutesOn.get(date) ?? 0) + paid);
      const wk = weekByDate.get(date);
      if (wk) minutesByWeek.set(wk, (minutesByWeek.get(wk) ?? 0) + paid);
      shifts++;
      if (weekends.has(date)) weekendCount++;
      // Only the shift's night switch counts, as in Fairness history. A Night
      // time of day alone sets just its group and color.
      if (a.shift_night_snapshot) nights++;
      if (timeOfDayOf(a) === "evening") {
        evenings++;
        eveningStarts.add(a.shift_start_snapshot);
      }
      if (employee?.preferred_time_of_day === a.shift_category_snapshot)
        matched++;
    }
    if (employee?.can_work_night_shift) nightStaff++;

    let minimum: PeriodMinimum | null = null;
    const required =
      employee?.minimum_paid_minutes ?? employee?.minimum_assignment_count;
    if (
      employee &&
      isActive(employee) &&
      employee.minimum_period !== "none" &&
      required &&
      counted.size > 0
    ) {
      const weekly = employee.minimum_period === "week";
      const hours = employee.minimum_paid_minutes !== null;
      const periods = weekly ? weeks : twoWeeks;
      const amount = (group: readonly string[]) =>
        group.reduce(
          (sum, date) =>
            sum +
            (hours
              ? (minutesOn.get(date) ?? 0)
              : (byDate.get(date)?.length ?? 0)),
          0,
        );
      minimum = {
        weekly,
        hours,
        required,
        goal: (required * counted.size) / (weekly ? 7 : 14),
        done: hours ? minutes : shifts,
        periods: periods.length,
        noPeriodStart: !weekly && !policy.twoWeekAnchorDate,
        short: periods.filter((group) => amount(group) < required).length,
      };
    }
    let overtimeMinutes = 0;
    for (const [week, weekMins] of minutesByWeek)
      overtimeMinutes += weeklyExcess(
        weekMins,
        policy,
        week === firstWeek ? paidBefore : 0,
      );
    const count = (n: number, can: boolean | undefined) =>
      n === 0 && can === false ? null : n;
    people.push({
      employeeId,
      displayName,
      employmentType: employee?.employment_type ?? null,
      byDate,
      minutes,
      overtimeMinutes,
      shifts,
      minimum,
      weekends: count(weekendCount, employee?.can_work_weekends),
      evenings: count(evenings, employee?.can_work_evening_shift),
      nights: count(nights, employee?.can_work_night_shift),
      preferred:
        employee?.preferred_time_of_day && shifts
          ? { matched, of: shifts }
          : null,
    });
  }
  const starts = [...eveningStarts].sort();
  const first = starts[0];
  const last = starts.at(-1);
  return {
    days,
    people,
    weekendDays: weekends.size,
    eveningStarts:
      !first || !last ? null : [...new Set([first, last])].join("–"),
    nightStaff,
  };
}

function sortValue(p: FairnessPerson, column: FairnessColumn): number | null {
  switch (column) {
    case "name":
      return 0;
    case "hours":
      return p.minutes;
    case "preferred":
      return p.preferred && preferredRatio(p.preferred);
    default:
      return p[column];
  }
}

/** People without a value for the column stay at the end either way. */
export function sortFairness(
  people: readonly FairnessPerson[],
  column: FairnessColumn,
  ascending: boolean,
): FairnessPerson[] {
  const byName = (a: FairnessPerson, b: FairnessPerson) =>
    a.displayName.localeCompare(b.displayName);
  const minRatio = (p: FairnessPerson) =>
    p.minimum && p.minimum.goal > 0 ? p.minimum.done / p.minimum.goal : 1;
  return [...people].sort((a, b) => {
    if (column === "name") return ascending ? byName(a, b) : byName(b, a);
    const x = sortValue(a, column);
    const y = sortValue(b, column);
    if (x === null || y === null)
      return Number(x === null) - Number(y === null) || byName(a, b);
    const diff = ascending ? x - y : y - x;
    if (diff) return diff;
    if (column === "hours") {
      const rDiff = ascending
        ? minRatio(a) - minRatio(b)
        : minRatio(b) - minRatio(a);
      if (rDiff) return rDiff;
    }
    return byName(a, b);
  });
}

const countNames = {
  weekends: ["weekend shift", "weekend shifts", "work weekends"],
  evenings: ["evening", "evenings", "work evenings"],
  nights: ["night", "nights", "work nights"],
} as const;

function onePerson(
  person: FairnessPerson,
  name: string,
  column: FairnessColumn,
): string {
  switch (column) {
    case "name":
      return `${name} has ${plural(person.shifts, "shift")} on these dates.`;
    case "hours":
      return `${name}: ${minimumTitle(person)}`;
    case "preferred":
      if (!person.shifts) return `${name} has no shifts on these dates.`;
      if (!person.employmentType)
        return `${name}’s preferred time of day is unavailable.`;
      return person.preferred
        ? `${name} gets the preferred time of day in ${preferenceLabel(person)} of shifts.`
        : `${name} has no preferred time of day.`;
    default: {
      const [one, many, verb] = countNames[column];
      const value = person[column];
      return value === null
        ? `${name} does not ${verb}.`
        : `${name} works ${value ? plural(value, one, many) : `no ${many}`} on these dates.`;
    }
  }
}

const listNames = new Intl.ListFormat("en", { type: "conjunction" });

/** One plain sentence or two on what the chosen column shows. */
export function fairnessHeading(
  people: readonly FairnessPerson[],
  column: FairnessColumn,
  everyone: readonly FairnessPerson[],
): string {
  if (!people.length) return "Nobody matches.";
  const short = shortNames(
    everyone.map((p) => ({ id: p.employeeId, display_name: p.displayName })),
  );
  const nameOf = (p: FairnessPerson) =>
    short.get(p.employeeId) ?? p.displayName;
  const names = (list: readonly FairnessPerson[]) =>
    listNames.format(list.map(nameOf).sort((a, b) => a.localeCompare(b)));
  const [only] = people;
  if (only && people.length === 1) return onePerson(only, nameOf(only), column);
  // Say so when a filter leaves people out: the most of four is not the most.
  const group =
    people.length < everyone.length ? `Of these ${people.length}, ` : "";
  const nobody = group ? "nobody" : "Nobody";

  if (column === "name")
    return `${plural(people.length, "person", "people")}, in order of name.`;

  if (column === "hours") {
    const judged = people.filter((p) => p.minimum && p.minimum.periods > 0);
    const waiting = people.filter((p) => p.minimum && !p.minimum.periods);
    if (!judged.length)
      return !waiting.length
        ? `${group}${nobody} has a current minimum.`
        : waiting.every((p) => p.minimum?.noPeriodStart)
          ? "Two-week minimums are not checked until Rules has the start of a pay period."
          : "These dates do not cover a full period for any minimum.";
    const shortfalls = judged.filter((p) => isUnderMinimum(p.minimum));
    const under = shortfalls.length;
    const part = shortfalls.filter(
      ({ minimum: m }) => m && m.done >= m.goal,
    ).length;
    const text =
      judged.length === 1
        ? under
          ? `${group}${names(judged)} falls short in at least one period.`
          : `${group}${names(judged)} meets the minimum in every full period shown.`
        : under
          ? `${group}${under} of ${judged.length} people checked ${under === 1 ? "is" : "are"} below their minimum in at least one period.`
          : `${group}All ${judged.length} people checked meet their minimum in every full period shown.`;
    const totals = part
      ? under === 1 && part === 1
        ? " They still meet the total for these dates."
        : ` ${part} of them still ${part === 1 ? "meets" : "meet"} the total for these dates.`
      : "";
    if (!waiting.length) return text + totals;
    const who =
      waiting.length > 3 ? `${waiting.length} people` : names(waiting);
    const reason = waiting.every((p) => p.minimum?.noPeriodStart)
      ? "Rules has no pay period start"
      : "these dates do not cover a full period";
    return `${text}${totals} ${who} ${waiting.length === 1 ? "was" : "were"} not checked because ${reason}.`;
  }

  if (column === "preferred") {
    const list = people.flatMap((p) =>
      p.preferred ? [{ p, ratio: preferredRatio(p.preferred) }] : [],
    );
    if (!list.length)
      return `${group}${nobody} has both a shift and a known preference on these dates.`;
    if (list.length === 1)
      return onePerson(list[0]!.p, nameOf(list[0]!.p), column);
    const lowest = Math.min(...list.map((x) => x.ratio));
    if (lowest === 1)
      return `${group}All ${list.length} people with shifts and a preference work at the time of day they prefer.`;
    const last = list.filter((x) => x.ratio === lowest).map((x) => x.p);
    const pct = shiftShare(lowest, 1);
    if (last.length === list.length)
      return `${group}All ${list.length} people with shifts and a preference get their preferred time of day on ${pct} of shifts.`;
    return `${group}${last.length > 3 ? `${last.length} people` : names(last)} ${last.length === 1 ? "gets" : "get"} the preferred time of day least often, ${pct} of shifts.`;
  }

  const [one, many, verb] = countNames[column];
  const able = people.filter((p) => p[column] !== null);
  const unable = people.filter((p) => p[column] === null);
  if (!able.length) return `${group}${nobody} can ${verb}.`;
  const most = Math.max(...able.map((p) => p[column] ?? 0));
  const top = able.filter((p) => p[column] === most);
  const article = /^[aeiou]/i.test(one) ? "an" : "a";
  const head =
    most === 0
      ? `${nobody} has ${article} ${one} on these dates.`
      : able.length === 1
        ? `${names(top)} works ${plural(most, one, many)}.`
        : top.length === 1
          ? `${names(top)} works the most ${many}, ${most}.`
          : top.length <= 3
            ? `${names(top)} each work the most ${many}, ${most}.`
            : `${nobody} works more than ${plural(most, one, many)}.`;
  const tail = !unable.length
    ? ""
    : unable.length > 2
      ? ` ${plural(able.length, "person", "people")} can work them.`
      : ` ${names(unable)} ${unable.length === 1 ? "does" : "do"} not ${verb}.`;
  return group + head + tail;
}

/** Shared shift-count rounding & pluralization for cells and tooltips. */
export function formatShiftGoal(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return plural(rounded, "shift");
}

/** The hover text behind an hours bar. */
export function minimumTitle(p: FairnessPerson): string {
  const m = p.minimum;
  if (!m)
    return `${hoursText(p.minutes)} h. ${p.employmentType ? "No minimum" : "Minimum unavailable"}.`;
  const amount = (n: number) =>
    m.hours ? `${hoursText(n)} h` : formatShiftGoal(n);
  const period = m.weekly ? "a week" : "two weeks";
  const share =
    m.goal === m.required
      ? ""
      : ` That is ${amount(m.goal)} for the days counted here.`;
  const result = m.noPeriodStart
    ? " Rules has no start of a pay period yet, so it is not checked."
    : !m.periods
      ? ` These dates do not include ${m.weekly ? "a whole week" : "a whole two-week period"}, so it is not checked.`
      : m.short
        ? ` Short in ${m.short} of ${plural(m.periods, m.weekly ? "week" : "two-week period")}.`
        : "";
  const done = m.hours
    ? amount(m.done)
    : `${hoursText(p.minutes)} h, ${amount(m.done)}`;
  return `${done}. The minimum is ${amount(m.required)} in ${period}.${share}${result}`;
}
