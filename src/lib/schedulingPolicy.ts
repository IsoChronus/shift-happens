import { appendToGroup } from "./grouping";
import { weekdayOffset } from "./calendar";
import type { SettingView, Weekday } from "./ipc";
import { canWorkShiftType } from "./timeOfDay";
import {
  hasPositionTraining,
  shiftsForRest,
  type AssignmentIndex,
} from "./board";
import { formatHours } from "./duration";
import type { Employee } from "./employees";
import {
  addLocalDays,
  dateBoundary,
  type LocalDate,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  moveDate,
  parseLocalDate,
} from "./localDate";
import { wallClockMinutes } from "./localDateTime";
import { scheduleDays } from "./periods";
import { isActive } from "./records";
import type { Assignment, DashboardData, Schedule } from "./schedules";

export interface SchedulingPolicy {
  readonly maxConsecutiveWorkdays: number;
  readonly quickTurnaroundRuleEnabled: boolean;
  readonly minimumRestMinutes: number;
  readonly workweekStart: Weekday;
  readonly twoWeekAnchorDate: string | null;
  readonly weeklyOvertimeThresholdMinutes: number;
  readonly holidayRotationStartYear: number;
}

const DEFAULT_POLICY: SchedulingPolicy = {
  maxConsecutiveWorkdays: 5,
  quickTurnaroundRuleEnabled: true,
  minimumRestMinutes: 600,
  workweekStart: "sunday",
  twoWeekAnchorDate: null,
  weeklyOvertimeThresholdMinutes: 2400,
  holidayRotationStartYear: 2026,
};

export interface PeriodRange {
  readonly start: string;
  readonly endInclusive: string;
  readonly endExclusive: string;
}

export function policyFromSettings(
  settings: readonly SettingView[],
): SchedulingPolicy {
  const policy = { ...DEFAULT_POLICY };
  for (const { key, value } of settings) {
    if (!value) continue;
    if (key === "quick_turnaround_rule_enabled" && value.kind === "boolean")
      policy.quickTurnaroundRuleEnabled = value.value;
    if (key === "max_consecutive_workdays" && value.kind === "integer")
      policy.maxConsecutiveWorkdays = value.value;
    if (
      key === "minimum_rest_minutes_between_shifts" &&
      value.kind === "integer"
    )
      policy.minimumRestMinutes = value.value;
    if (key === "workweek_start_weekday" && value.kind === "weekday")
      policy.workweekStart = value.value;
    if (key === "two_week_period_anchor_date" && value.kind === "date")
      policy.twoWeekAnchorDate = value.value;
    if (key === "weekly_overtime_threshold_minutes" && value.kind === "integer")
      policy.weeklyOvertimeThresholdMinutes = value.value;
    if (key === "holiday_rotation_start_year" && value.kind === "integer")
      policy.holidayRotationStartYear = value.value;
  }
  return policy;
}

/**
 * Workweek containing `date`, matching Rust `local_values::workweek_start`
 * (`offset = ((weekday - start) % 7 + 7) % 7`).
 */
export function workweekRange(
  date: string,
  workweekStart: Weekday,
): PeriodRange | null {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return null;
  return weekAlignedRange(parsed.value, workweekStart, 7);
}

function weekAlignedRange(date: LocalDate, start: Weekday, length: 7 | 14) {
  const offset = weekdayOffset(date, start);
  const first = addLocalDays(date, -offset);
  return first.ok ? periodRange(first.value, length) : null;
}

function periodRange(start: LocalDate, length: 7 | 14): PeriodRange | null {
  const last = addLocalDays(start, length - 1);
  const until = addLocalDays(start, length);
  if (!last.ok || !until.ok) return null;
  return {
    start: formatLocalDate(start),
    endInclusive: formatLocalDate(last.value),
    endExclusive: formatLocalDate(until.value),
  };
}

/**
 * Two-week pay period containing `date`, matching Rust `local_values.rs`:
 * uses Euclidean floor `Math.floor(days / 14) * 14` so dates before the anchor
 * align identically to Rust's `div_euclid(14)`. Falls back to two consecutive
 * `workweekStart` weeks when no anchor date is configured.
 */
export function anchoredTwoWeekRange(
  date: string,
  anchorDate: string | null,
  workweekStart: Weekday,
): PeriodRange | null {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return null;
  if (anchorDate) {
    const anchor = parseLocalDate(anchorDate);
    if (anchor.ok) {
      const diff =
        localDateOrdinal(parsed.value) - localDateOrdinal(anchor.value);
      const startOffset = Math.floor(diff / 14) * 14;
      const startRes = addLocalDays(anchor.value, startOffset);
      return startRes.ok ? periodRange(startRes.value, 14) : null;
    }
  }
  return weekAlignedRange(parsed.value, workweekStart, 14);
}

const shareFormat = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 1,
});
const preciseShare = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 5,
});
export function shiftShare(count: number, total: number) {
  if (!total) return "—";
  const share = count / total;
  // A single match or miss on a long schedule must not round to 0% or 100%.
  const edge = Math.min(share, 1 - share);
  return (edge > 0 && edge <= 0.0005 ? preciseShare : shareFormat).format(
    share,
  );
}

export function isWeekendOperationalDate(date: string): boolean {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return false;
  const wd = localWeekday(parsed.value);
  return wd === 0 || wd === 6;
}

export function employeeMatchesShiftBasics(
  emp: Employee,
  shift: Assignment,
): boolean {
  // Only the editor knows whether entered availability covers this shift.
  if (
    !canWorkShiftType(
      emp,
      shift.shift_category_snapshot,
      shift.shift_night_snapshot,
    )
  )
    return false;
  if (!hasPositionTraining(emp, shift.position_seed_key_snapshot)) return false;
  if (shift.holiday_name_snapshot && !emp.can_work_holidays) return false;
  return (
    emp.can_work_weekends || !isWeekendOperationalDate(shift.schedule_date)
  );
}

export function nightsAndWeekends(shifts: readonly Assignment[]) {
  let nights = 0;
  let weekends = 0;
  for (const shift of shifts) {
    if (shift.shift_night_snapshot) nights++;
    if (isWeekendOperationalDate(shift.schedule_date)) weekends++;
  }
  return { nights, weekends };
}

export interface StaffWindowMetrics {
  readonly visiblePaidMinutes: number;
  readonly targetMinutes: number | null;
  /** Paid time over the weekly threshold on the dates shown. */
  readonly overtimeMinutes: number;
  /** Include off-page hours when projecting the impact of a move. */
  readonly workweekOvertimeMinutes: number;
  /** Deficit across comparable pay periods, before time off explanations. */
  readonly shortfallMinutes: number;
}

type RestShift = Pick<
  Assignment,
  | "actual_start_datetime"
  | "actual_end_datetime"
  | "shift_recovery_snapshot"
  | "assignment_source"
> &
  Partial<Pick<Assignment, "open_shift">>;

/**
 * Rest from the end of `prior` to the start of `next` when a rest rule
 * applies and the rest is shorter than it allows; otherwise null. A shift
 * that overlaps the other owes no rest. One that starts as the other ends
 * has 0 minutes of rest, as in generation and validation.
 */
export function shortRestMinutes(
  prior: RestShift,
  next: RestShift,
  policy: SchedulingPolicy,
): number | null {
  return shortGap(prior, next, policy);
}

// The roster sweep already parsed both clocks to order and validate shifts.
function shortGap(
  prior: RestShift,
  next: RestShift,
  policy: SchedulingPolicy,
  priorEnd?: number | null,
  nextStart?: number | null,
): number | null {
  // Assignment timestamps are fixed-width local datetimes.
  if (
    prior.actual_end_datetime > next.actual_start_datetime ||
    (!policy.quickTurnaroundRuleEnabled && !prior.shift_recovery_snapshot)
  )
    return null;
  const end = priorEnd ?? wallClockMinutes(prior.actual_end_datetime);
  const start = nextStart ?? wallClockMinutes(next.actual_start_datetime);
  if (end === null || start === null) return null;
  const gap = start - end;
  return gap < policy.minimumRestMinutes ? gap : null;
}

/**
 * Of a stretch so far and the shift joining it, the one the next rest is
 * measured from: the later end; on equal ends, one a rest rule applies to,
 * then a generated shift, then a recovery shift. Validation's stretches hold
 * only generated shifts, and there it keeps the stretch's shift on equal
 * ends unless only the joining one is a recovery shift. This order picks
 * the same shift: with quick turnarounds off, a rule applies only after
 * recovery shifts.
 */
export function stretchEnd<T extends RestShift>(
  latest: T | undefined,
  next: T,
  policy: SchedulingPolicy,
): T {
  const priority = (shift: T) =>
    (policy.quickTurnaroundRuleEnabled || shift.shift_recovery_snapshot
      ? 4
      : 0) +
    (shift.assignment_source === "generated" ? 2 : 0) +
    (shift.shift_recovery_snapshot ? 1 : 0);
  return !latest ||
    next.actual_end_datetime > latest.actual_end_datetime ||
    (next.actual_end_datetime === latest.actual_end_datetime &&
      priority(next) > priority(latest))
    ? next
    : latest;
}

/**
 * Wall-clock minutes of a shift's end, when its start and end parse and it
 * lasts from 1 minute to under a day; otherwise null. Validation measures no
 * rest across a shift without such an interval.
 */
function restIntervalEnd(
  shift: RestShift,
  start: number | null,
): number | null {
  const end = wallClockMinutes(shift.actual_end_datetime);
  if (start === null || end === null) return null;
  return end - start >= 1 && end - start <= 1439 ? end : null;
}

/** Ascending, with a missing value first. */
function compareKnown(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a - b;
}

/**
 * Short rests in one person's shifts, measured as validation does.
 * Overlapping shifts are one stretch, so rest runs from the latest end so
 * far to the next start; a shift that starts as the stretch ends has 0
 * minutes of rest. Manual shifts are exempt from rest
 * rules, so they neither count nor hide a short gap between other shifts.
 * As in validation, a start that does not parse skips the person's rest
 * check, and a shift without a usable interval ends the stretch: rest is
 * never measured across it.
 */
function shortRests<T extends RestShift>(
  shifts: Iterable<T>,
  policy: SchedulingPolicy,
): { prior: T; next: T; minutes: number }[] {
  const keyed = [...shifts]
    .filter((shift) => !shift.open_shift)
    .map((shift) => {
      const start = wallClockMinutes(shift.actual_start_datetime);
      return { shift, start, end: restIntervalEnd(shift, start) };
    });
  if (keyed.some(({ start }) => start === null)) return [];
  // Validation's order: start, generated before manual, then end.
  keyed.sort(
    (a, b) =>
      compareKnown(a.start, b.start) ||
      Number(a.shift.assignment_source === "manual") -
        Number(b.shift.assignment_source === "manual") ||
      compareKnown(a.end, b.end),
  );
  const found: { prior: T; next: T; minutes: number }[] = [];
  let latest: (typeof keyed)[number] | undefined;
  for (const current of keyed) {
    if (current.end === null) {
      latest = undefined;
      continue;
    }
    const next = current.shift;
    if (next.assignment_source === "manual") continue;
    if (latest) {
      const minutes = shortGap(
        latest.shift,
        next,
        policy,
        latest.end,
        current.start,
      );
      if (minutes !== null) found.push({ prior: latest.shift, next, minutes });
    }
    if (stretchEnd(latest?.shift, next, policy) === next) latest = current;
  }
  return found;
}

/** All gaps between a person's generated shifts, including long rests. */
export function ruledRests<T extends RestShift>(shifts: Iterable<T>) {
  return shortRests(shifts, {
    ...DEFAULT_POLICY,
    quickTurnaroundRuleEnabled: true,
    minimumRestMinutes: Infinity,
  });
}

/** One person's staffed shifts by operational-day ordinal: all, and nights. */
function shiftsByDay(shifts: readonly Assignment[]) {
  const all = new Map<number, Assignment[]>();
  const nights = new Map<number, Assignment[]>();
  for (const a of shifts) {
    if (a.open_shift) continue;
    const parsed = parseLocalDate(a.schedule_date);
    if (!parsed.ok) continue;
    const ord = localDateOrdinal(parsed.value);
    appendToGroup(all, ord, a);
    if (a.shift_night_snapshot) appendToGroup(nights, ord, a);
  }
  return { all, nights };
}

/** Runs of consecutive numbers, such as day ordinals, lowest first. */
export function consecutiveRuns(ordinals: Iterable<number>): number[][] {
  const runs: number[][] = [];
  for (const ord of [...ordinals].sort((a, b) => a - b)) {
    const run = runs.at(-1);
    if (run?.at(-1) === ord - 1) run.push(ord);
    else runs.push([ord]);
  }
  return runs;
}

/** Runs of consecutive dates, earliest first. */
export function workRuns(dates: Iterable<string>) {
  const byDay = new Map<number, string>();
  for (const date of dates) {
    const parsed = parseLocalDate(date);
    if (parsed.ok) byDay.set(localDateOrdinal(parsed.value), date);
  }
  return consecutiveRuns(byDay.keys()).map((run) => ({
    start: byDay.get(run[0]!)!,
    end: byDay.get(run.at(-1)!)!,
    days: run.length,
  }));
}

export function longestRun(dates: Iterable<string>) {
  let longest = 0;
  for (const run of workRuns(dates)) longest = Math.max(longest, run.days);
  return longest;
}

/** How many days in a row someone works once a shift on `date` joins the ones
 * they keep. */
export function daysInARowWith(
  date: string,
  kept: readonly Pick<Assignment, "schedule_date">[],
): number {
  if (!parseLocalDate(date).ok) return 0;
  // Counted outward from the date: the swap list asks this for every shift, so
  // sorting all of a person's dates each time would be slow in a long schedule.
  const days = new Set(kept.map((s) => s.schedule_date));
  let count = 1;
  for (const step of [-1, 1])
    for (
      let day = moveDate(date, step);
      days.has(day);
      day = moveDate(day, step)
    )
      count++;
  return count;
}

/** The shortest run of workdays flagged as a long streak. */
function longStreakDays(policy: SchedulingPolicy) {
  return Math.max(4, policy.maxConsecutiveWorkdays);
}

export interface FatigueHighlight {
  readonly kind: "clopening" | "night_streak" | "consecutive_streak";
  readonly detail: string;
}

/**
 * Maps each assignment ID involved in a quick turnaround (< minimumRestMinutes),
 * >=3 consecutive night streak, or >=max(4, maxConsecutiveWorkdays) streak so
 * the board's optional Fatigue Lens illuminates exact offending shifts across
 * 1W, 2W, Focus+Context, and the 4W/6W Code Grid.
 */
export function computeFatigueHighlights(
  roster: Pick<AssignmentIndex, "byPerson" | "beside">,
  policy: SchedulingPolicy,
): Map<string, FatigueHighlight> {
  const result = new Map<string, FatigueHighlight>();
  const markRuns = (
    days: ReadonlyMap<number, readonly Assignment[]>,
    minLen: number,
    kind: "night_streak" | "consecutive_streak",
  ) => {
    for (const run of consecutiveRuns(days.keys())) {
      const len = run.length;
      if (len < minLen) continue;
      for (const ord of run) {
        for (const a of days.get(ord) ?? []) {
          if (result.has(a.id)) continue;
          result.set(a.id, {
            kind,
            detail:
              kind === "night_streak"
                ? `${len} consecutive night shifts`
                : `${len} consecutive working days`,
          });
        }
      }
    }
  };

  for (const id of roster.byPerson.keys()) {
    const shifts = shiftsForRest(roster, id);
    // 1. Consecutive working days & consecutive nights
    const { all, nights } = shiftsByDay(shifts);
    markRuns(nights, 3, "night_streak");
    markRuns(all, longStreakDays(policy), "consecutive_streak");

    // 2. Quick turnarounds (highest priority — overrides streak highlights)
    for (const { prior, next, minutes } of shortRests(shifts, policy)) {
      const rest = formatHours(minutes);
      const flag: FatigueHighlight = {
        kind: "clopening",
        detail: `${rest} between generated shifts. The minimum is ${formatHours(policy.minimumRestMinutes)}.`,
      };
      result.set(prior.id, flag);
      result.set(next.id, flag);
    }
  }
  return result;
}

function periodLookup(policy: SchedulingPolicy) {
  const byDate = new Map<
    string,
    { week: PeriodRange | null; twoWeek: PeriodRange | null }
  >();
  return function lookup(date: string) {
    const cached = byDate.get(date);
    if (cached) return cached;
    const periods = {
      week: workweekRange(date, policy.workweekStart),
      twoWeek: policy.twoWeekAnchorDate
        ? anchoredTwoWeekRange(
            date,
            policy.twoWeekAnchorDate,
            policy.workweekStart,
          )
        : null,
    };
    byDate.set(date, periods);
    return periods;
  };
}

// Resolve periods once per operational date, including days with no assignments.
// Complete periods count toward minimums even when someone worked zero shifts.
function periodCalendar(dates: readonly string[], policy: SchedulingPolicy) {
  const first = dates[0];
  const last = dates.at(-1);
  const weeks = new Map<string, PeriodRange>();
  const twoWeeks = new Map<string, PeriodRange>();
  const lookup = periodLookup(policy);
  for (const date of dates) {
    const { week, twoWeek } = lookup(date);
    if (week) weeks.set(week.start, week);
    if (twoWeek) twoWeeks.set(twoWeek.start, twoWeek);
  }
  // Both the full schedule and its visible slice have consecutive dates.
  const complete = (range: PeriodRange) =>
    first && last && range.start >= first && range.endInclusive <= last;
  return {
    lookup,
    weeks,
    days: dates.length,
    completeWeeks: [...weeks.values()].filter(complete),
    completeTwoWeeks: [...twoWeeks.values()].filter(complete),
  };
}

type PaidShift = Pick<
  Assignment,
  | "assigned_employee_id"
  | "schedule_date"
  | "actual_start_datetime"
  | "actual_end_datetime"
  | "shift_paid_minutes_snapshot"
> &
  Partial<Pick<Assignment, "open_shift">>;

function paidShifts<T extends PaidShift>(assignments: Iterable<T>) {
  type Timed = { a: T; start: number | null; end: number | null };
  const byPerson = new Map<string, Timed[]>();
  for (const a of assignments) {
    const id = a.assigned_employee_id;
    if (a.open_shift || !id) continue;
    const start = wallClockMinutes(a.actual_start_datetime);
    const end = wallClockMinutes(a.actual_end_datetime);
    // Unreadable intervals keep their captured pay. Coverage needs the
    // start and the elapsed minutes, so keep these rows in the group too.
    appendToGroup(byPerson, id, { a, start, end });
  }
  const paid = new Map<T, number>();
  for (const list of byPerson.values()) {
    if (list.length < 2) continue;
    // Identical intervals can belong to different operational dates when
    // one starts after midnight. Credit the earlier date as validation does.
    list.sort(
      (x, y) =>
        (x.start ?? 0) - (y.start ?? 0) ||
        (y.end ?? 0) - (x.end ?? 0) ||
        x.a.schedule_date.localeCompare(y.a.schedule_date),
    );
    let reach = -Infinity;
    for (const { a, start, end } of list) {
      if (start === null || end === null) continue;
      if (reach > start) {
        const shared = Math.min(reach, end) - start;
        paid.set(a, Math.max(0, a.shift_paid_minutes_snapshot - shared));
      }
      reach = Math.max(reach, end);
    }
  }
  return {
    byPerson,
    minutes: (a: T) => paid.get(a) ?? a.shift_paid_minutes_snapshot,
  };
}

/**
 * Paid minutes for each shift, paying time two of a person's shifts share
 * once, as in a double shift. The later shift, or the shorter on a tied
 * start, loses the shared minutes; each shift keeps its own unpaid lunch.
 * Matches the desktop's hours rule.
 */
export function paidOnce<T extends PaidShift>(
  assignments: Iterable<T>,
): (a: T) => number {
  return paidShifts(assignments).minutes;
}

export function totalPaidMinutes(shifts: readonly Assignment[]) {
  const paid = paidOnce(shifts);
  return shifts.reduce((sum, shift) => sum + paid(shift), 0);
}

type Totals = Map<string, { minutes: number; shifts: number }>;
function recordShift(
  totals: Totals,
  period: PeriodRange,
  paid: number,
  shifts = 1,
) {
  const total = totals.get(period.start) ?? { minutes: 0, shifts: 0 };
  total.minutes += paid;
  total.shifts += shifts;
  totals.set(period.start, total);
}

/** Earlier dates use up the threshold but earn their own overtime. */
export function weeklyExcess(
  minutes: number,
  policy: SchedulingPolicy,
  paidBefore = 0,
) {
  const remaining = Math.max(
    0,
    policy.weeklyOvertimeThresholdMinutes - paidBefore,
  );
  return Math.max(0, minutes - remaining);
}

function weeklyOvertime(totals: Totals | undefined, policy: SchedulingPolicy) {
  let overtime = 0;
  for (const { minutes } of totals?.values() ?? [])
    overtime += weeklyExcess(minutes, policy);
  return overtime;
}

// Required coverage includes the break, even when it is unpaid.
const elapsed = (a: Assignment) =>
  a.shift_paid_minutes_snapshot + a.shift_lunch_minutes_snapshot;

function requiredMinutes(assignments: readonly Assignment[]) {
  let minutes = 0;
  for (const row of assignments) {
    const duration = elapsed(row);
    if (!Number.isInteger(duration) || duration <= 0 || duration >= 1440)
      return null;
    minutes += duration;
  }
  return minutes;
}

// Compute paid hours, open slots and weekly overtime together. Avoid building
// a complete period calendar and sortable fairness rows for both drafts.
export function draftWorkload(
  assignments: readonly Assignment[],
  policy: SchedulingPolicy = DEFAULT_POLICY,
  blocked?: ReadonlyMap<string, { severity: "error" }>,
) {
  const weeks = new Map<string, PeriodRange | null>();
  const { byPerson, minutes } = paidShifts(assignments);
  let uncoveredMinutes = blocked ? requiredMinutes(assignments) : null;
  let openSlots = assignments.length;
  let totalScheduledMinutes = 0;
  let totalOvertimeMinutes = 0;
  for (const shifts of byPerson.values()) {
    openSlots -= shifts.length;
    const totals: Totals = new Map();
    let coveredUntil = -Infinity;
    for (const { a, start } of shifts) {
      // Subtract only newly covered time. Blocked shifts still count for pay.
      if (uncoveredMinutes !== null && !blocked?.has(a.id)) {
        if (start === null) uncoveredMinutes = null;
        else {
          const end = start + elapsed(a);
          uncoveredMinutes -= Math.max(0, end - Math.max(start, coveredUntil));
          coveredUntil = Math.max(coveredUntil, end);
        }
      }
      const paid = minutes(a);
      totalScheduledMinutes += paid;
      let week = weeks.get(a.schedule_date);
      if (week === undefined) {
        week = workweekRange(a.schedule_date, policy.workweekStart);
        weeks.set(a.schedule_date, week);
      }
      if (week) recordShift(totals, week, paid);
    }
    totalOvertimeMinutes += weeklyOvertime(totals, policy);
  }
  return {
    openSlots,
    totalOvertimeMinutes,
    totalScheduledMinutes,
    uncoveredMinutes,
  };
}

function minimumStatus(
  employee: Employee | undefined,
  calendar: ReturnType<typeof periodCalendar>,
  totals?: Totals,
) {
  if (!employee || !isActive(employee) || employee.minimum_period === "none")
    return null;
  const weekly = employee.minimum_period === "week";
  const periods = weekly ? calendar.completeWeeks : calendar.completeTwoWeeks;
  const required =
    employee.minimum_paid_minutes ?? employee.minimum_assignment_count;
  if (required === null) return null;
  // Extra hours in a different period cannot make up this period's deficit.
  const hours = employee.minimum_paid_minutes !== null;
  let shortfall = 0;
  let firstShort: PeriodRange | null = null;
  let missed = 0;
  for (const range of periods) {
    const total = totals?.get(range.start);
    const amount = hours ? (total?.minutes ?? 0) : (total?.shifts ?? 0);
    if (amount < required) {
      firstShort ??= range;
      shortfall += required - amount;
      missed++;
    }
  }
  return {
    weekly,
    hours,
    required,
    periods: periods.length,
    // A partial period prevents a like-for-like target for the whole view.
    target:
      periods.length && periods.length * (weekly ? 7 : 14) === calendar.days
        ? required * periods.length
        : null,
    shortfall,
    firstShort,
    missed,
  };
}

export type StaffMinimum = NonNullable<ReturnType<typeof minimumStatus>> & {
  missingAnchor: boolean;
};

/** Staff uses the board's complete-period checks with the dashboard's daily totals. */
export function staffMinimums(
  employees: readonly Employee[],
  schedule: Schedule,
  policy: SchedulingPolicy,
  days: NonNullable<DashboardData["employee_days"]>,
): ReadonlyMap<string, StaffMinimum> {
  const { start_date: start, end_date: end } = schedule;
  const dates = scheduleDays(start, end);
  const calendar = periodCalendar(dates, policy);
  const result = new Map<string, StaffMinimum>();
  for (const person of employees) {
    if (!isActive(person) || person.minimum_period === "none") continue;
    const totals: Totals = new Map();
    for (const [date, [paid, count]] of Object.entries(days[person.id] ?? {})) {
      const { week, twoWeek } = calendar.lookup(date);
      const period = person.minimum_period === "week" ? week : twoWeek;
      if (period) recordShift(totals, period, paid, count);
    }
    const minimum = minimumStatus(person, calendar, totals);
    if (!minimum) continue;
    result.set(person.id, {
      ...minimum,
      missingAnchor: !minimum.weekly && !policy.twoWeekAnchorDate,
    });
  }
  return result;
}

export function computeStaffWindowMetrics(
  assignmentsInPeriod: (first: string, last: string) => readonly Assignment[],
  visibleDates: readonly string[],
  employeesById: ReadonlyMap<string, Employee>,
  policy: SchedulingPolicy,
): ReadonlyMap<string, StaffWindowMetrics> {
  const calendar = periodCalendar(visibleDates, policy);
  const first = visibleDates[0];
  const last = visibleDates.at(-1);
  if (!first || !last) return new Map();
  const earliest = calendar.lookup(first).week?.start ?? first;
  const lastWeek = calendar.lookup(last).week;
  const latest = lastWeek?.endInclusive ?? last;
  const totals = new Map<
    string,
    {
      minutes: number;
      before: number;
      after: number;
      weekly: Totals;
      twoWeekly: Totals;
    }
  >();
  // Either neighbor can take shared minutes. A last-day shift starting
  // after midnight can be the later half of a double on the next date.
  const shifts = assignmentsInPeriod(
    moveDate(earliest, -1) || earliest,
    moveDate(latest, 1) || latest,
  );
  const paidMinutes = paidOnce(shifts);
  for (const a of shifts) {
    if (a.schedule_date < earliest || a.schedule_date > latest) continue;
    const id = a.assigned_employee_id;
    if (a.open_shift || !id) continue;
    const paid = paidMinutes(a);
    const staff = totals.get(id) ?? {
      minutes: 0,
      before: 0,
      after: 0,
      weekly: new Map() as Totals,
      twoWeekly: new Map() as Totals,
    };
    totals.set(id, staff);
    if (a.schedule_date < first) staff.before += paid;
    else if (a.schedule_date > last) staff.after += paid;
    else staff.minutes += paid;
    const { week, twoWeek } = calendar.lookup(a.schedule_date);
    if (week && calendar.weeks.has(week.start))
      recordShift(staff.weekly, week, paid);
    if (twoWeek && employeesById.get(id)?.minimum_period === "two_week")
      recordShift(staff.twoWeekly, twoWeek, paid);
  }

  const result = new Map<string, StaffWindowMetrics>();
  for (const id of new Set([...employeesById.keys(), ...totals.keys()])) {
    const emp = employeesById.get(id);
    const staff = totals.get(id);
    let overtimeMinutes = 0;
    let workweekOvertimeMinutes = 0;
    if (staff) {
      for (const [start, { minutes }] of staff.weekly) {
        const before = start === earliest ? staff.before : 0;
        const after = start === lastWeek?.start ? staff.after : 0;
        overtimeMinutes += weeklyExcess(
          minutes - before - after,
          policy,
          before,
        );
        workweekOvertimeMinutes += weeklyExcess(minutes, policy);
      }
    }
    const twoWeek = emp?.minimum_period === "two_week";
    const minimum =
      emp?.minimum_paid_minutes != null
        ? minimumStatus(
            emp,
            calendar,
            twoWeek ? staff?.twoWeekly : staff?.weekly,
          )
        : null;
    result.set(id, {
      visiblePaidMinutes: staff?.minutes ?? 0,
      targetMinutes: minimum?.target ?? null,
      overtimeMinutes,
      workweekOvertimeMinutes,
      shortfallMinutes: minimum?.shortfall ?? 0,
    });
  }
  return result;
}

/** One person's hours in a whole schedule. */
export interface PersonHours {
  readonly employeeId: string;
  readonly displayName: string;
  /** Null for former staff. */
  readonly employmentType: Employee["employment_type"] | null;
  /** Hours in this schedule (plus neighboring schedules in the same workweek)
   * before eligibility checks. `remaining` is null when a two-week cap has no
   * pay-period start configured yet. */
  readonly roomOn: (
    date: string,
  ) => { scheduled: number; remaining: number | null } | null;
  readonly overtimeShift: Assignment | undefined;
  readonly overtimeMinutes: number;
}

/** Everyone's hours in the schedule, also of active staff without a shift. */
export function scheduleHours(
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
) {
  const lookup = periodLookup(policy);
  let totalOtMinutes = 0;
  const people = [...roster.employeeNames].map(
    ([employeeId, displayName]): PersonHours => {
      const emp = roster.employeesById.get(employeeId);
      const ownShifts = roster.byPerson.get(employeeId) ?? [];
      const neighborShifts = roster.beside.get(employeeId) ?? [];
      const allShifts = neighborShifts.length
        ? [...ownShifts, ...neighborShifts]
        : ownShifts;
      const byWeek: Totals = new Map();
      const byTwoWeek: Totals = new Map();
      const ownByWeek: Totals = new Map();
      const beforeByWeek: Totals = new Map();
      const first = ownShifts[0];
      const paidOf = paidOnce(allShifts);
      for (const a of allShifts) {
        const paid = paidOf(a);
        const { week, twoWeek } = lookup(a.schedule_date);
        if (week) {
          recordShift(byWeek, week, paid);
          if (first && a.schedule_id === first.schedule_id)
            recordShift(ownByWeek, week, paid);
          else if (first && a.schedule_date < first.schedule_date)
            recordShift(beforeByWeek, week, paid);
        }
        if (twoWeek && emp?.maximum_period === "two_week")
          recordShift(byTwoWeek, twoWeek, paid);
      }
      // Earlier work consumes the threshold. Later work affects remaining
      // capacity but cannot make an earlier shift earn overtime.
      const overtimeWeeks = new Set<string>();
      let overtimeMinutes = 0;
      for (const [start, { minutes }] of ownByWeek) {
        const excess = weeklyExcess(
          minutes,
          policy,
          beforeByWeek.get(start)?.minutes,
        );
        if (excess > 0) overtimeWeeks.add(start);
        overtimeMinutes += excess;
      }
      totalOtMinutes += overtimeMinutes;
      // Prefer the latest unlocked, paid shift in an overtime week. Keep a
      // locked shift available for inspection if there is nothing to move.
      let overtimeShift: Assignment | undefined;
      if (overtimeMinutes > 0) {
        for (let i = ownShifts.length - 1; i >= 0; i--) {
          const shift = ownShifts[i]!;
          const { week } = lookup(shift.schedule_date);
          if (!week || !paidOf(shift) || !overtimeWeeks.has(week.start))
            continue;
          overtimeShift ??= shift;
          if (!shift.locked) {
            overtimeShift = shift;
            break;
          }
        }
      }
      return {
        employeeId,
        displayName,
        employmentType: emp?.employment_type ?? null,
        roomOn(date) {
          const { week, twoWeek } = lookup(date);
          if (!emp || !week) return null;
          const scheduled = byWeek.get(week.start)?.minutes ?? 0;
          let remaining: number | null =
            policy.weeklyOvertimeThresholdMinutes - scheduled;
          const maximum = emp.maximum_paid_minutes;
          if (maximum !== null) {
            if (emp.maximum_period === "two_week") {
              if (!twoWeek) return { scheduled, remaining: null };
              remaining = Math.min(
                remaining,
                maximum - (byTwoWeek.get(twoWeek.start)?.minutes ?? 0),
              );
            } else {
              remaining = Math.min(remaining, maximum - scheduled);
            }
          }
          return {
            scheduled,
            remaining: remaining === null ? null : Math.max(0, remaining),
          };
        },
        overtimeMinutes,
        overtimeShift,
      };
    },
  );
  return {
    people,
    totalOtMinutes,
    workweekOf: (date: string) => workweekRange(date, policy.workweekStart),
  };
}

/** Openings add a shift. Trades also remove one, so keep the two latest
 * ends in case the shift being traded ends last. */
function indexRest(shifts: readonly Assignment[], policy: SchedulingPolicy) {
  const ordered = [...shifts].sort((a, b) =>
    a.actual_start_datetime.localeCompare(b.actual_start_datetime),
  );
  let latest: Assignment | undefined;
  let second: Assignment | undefined;
  const { all: days } = shiftsByDay(shifts);
  const day = (shift: Assignment) => {
    const parsed = parseLocalDate(shift.schedule_date);
    return parsed.ok ? localDateOrdinal(parsed.value) : NaN;
  };
  const prior = ordered.map((shift) => {
    if (stretchEnd(latest, shift, policy) === shift) {
      second = latest;
      latest = shift;
    } else second = stretchEnd(second, shift, policy);
    return { latest, second };
  });
  const runs = new Map<number, number[]>();
  for (const run of consecutiveRuns(days.keys()))
    for (const date of run) runs.set(date, run);

  return (gets: Assignment, gives?: Assignment) => {
    const at = dateBoundary(
      ordered,
      (s) => s.actual_start_datetime,
      gets.actual_start_datetime,
      true,
    );
    const ends = prior[at - 1];
    const prev =
      gives && ends?.latest?.id === gives.id ? ends.second : ends?.latest;
    const next =
      gives && ordered[at]?.id === gives.id ? ordered[at + 1] : ordered[at];

    // An operational day disappears only when its last shift leaves.
    const date = day(gets);
    const lost = gives ? day(gives) : null;
    const sameDay = days.get(date)?.find((s) => s.id !== gives?.id);
    let first = runs.get(date - 1)?.[0] ?? date;
    let last = runs.get(date + 1)?.at(-1) ?? date;
    if (lost !== null && days.get(lost)?.length === 1) {
      if (lost < date) first = Math.max(first, lost + 1);
      if (lost > date) last = Math.min(last, lost - 1);
    }
    return { prev, next, sameDay, run: last - first + 1 };
  };
}

/** Compare openings or trades against the same roster, indexing each person on demand. */
export function createRestLookup(
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
) {
  const people = new Map<string, ReturnType<typeof indexRest>>();
  return (
    id: string,
    gets: ReturnType<typeof prepareRestCalculation>,
    gives?: Assignment,
  ) => {
    let index = people.get(id);
    if (!index) {
      index = indexRest(shiftsForRest(roster, id), policy);
      people.set(id, index);
    }
    const { prev, next, run, sameDay } = index(gets.targetShift, gives);
    return {
      run,
      sameDay,
      ...restBetween(prev ?? null, next ?? null, gets),
    };
  };
}

// The target's local timestamps and week are shared by the entire candidate list.
export function prepareRestCalculation(
  targetShift: Assignment,
  policy: SchedulingPolicy,
) {
  return {
    targetShift,
    policy,
    week: workweekRange(targetShift.schedule_date, policy.workweekStart),
    start: wallClockMinutes(targetShift.actual_start_datetime),
    end: wallClockMinutes(targetShift.actual_end_datetime),
  };
}

/** Break ties just as the indexed lookup does, in start-time order. */
function tiedEnd(a: Assignment, b: Assignment, policy: SchedulingPolicy) {
  return a.actual_start_datetime <= b.actual_start_datetime
    ? stretchEnd(a, b, policy)
    : stretchEnd(b, a, policy);
}

export function computeCandidateRestContext(
  employeeId: string,
  allAssignments: readonly Assignment[],
  target: ReturnType<typeof prepareRestCalculation>,
) {
  const { targetShift, policy, week } = target;
  let workweekNightCount = Number(targetShift.shift_night_snapshot);
  let previousShift: Assignment | null = null;
  let nextShift: Assignment | null = null;
  for (const a of allAssignments) {
    if (
      a.id === targetShift.id ||
      a.open_shift ||
      a.assigned_employee_id !== employeeId
    )
      continue;
    if (
      a.shift_night_snapshot &&
      week &&
      a.schedule_date >= week.start &&
      a.schedule_date < week.endExclusive
    )
      workweekNightCount++;
    // Assignment timestamps are verified, fixed-width local datetimes.
    // Find the nearest boundaries before parsing clock values.
    const from = a.actual_start_datetime;
    const to = a.actual_end_datetime;
    if (from <= targetShift.actual_start_datetime) {
      if (!previousShift || to > previousShift.actual_end_datetime)
        previousShift = a;
      else if (to === previousShift.actual_end_datetime)
        previousShift = tiedEnd(previousShift, a, policy);
    } else if (nextShift === null || from < nextShift.actual_start_datetime)
      nextShift = a;
  }
  return {
    ...restBetween(previousShift, nextShift, target),
    workweekNightCount,
  };
}

function restBetween(
  previousShift: Assignment | null,
  nextShift: Assignment | null,
  {
    targetShift,
    policy,
    start,
    end,
  }: ReturnType<typeof prepareRestCalculation>,
) {
  const prior = previousShift
    ? wallClockMinutes(previousShift.actual_end_datetime)
    : null;
  const next = nextShift
    ? wallClockMinutes(nextShift.actual_start_datetime)
    : null;
  const before = prior === null || start === null ? null : start - prior;
  const after = next === null || end === null ? null : next - end;
  const overlap =
    (before !== null && before < 0) || (after !== null && after < 0);
  // With the minimum rest rule off, only a recovery shift still needs the rest.
  const isShort = (gap: number | null, recovery: boolean) =>
    gap !== null &&
    gap >= 0 &&
    gap < policy.minimumRestMinutes &&
    (policy.quickTurnaroundRuleEnabled || recovery);
  const shortBefore = isShort(
    before,
    previousShift?.shift_recovery_snapshot ?? false,
  );
  const shortAfter = isShort(after, targetShift.shift_recovery_snapshot);
  return {
    /** The shift that ends last of those starting by the time this one does. */
    previousShift,
    /** The first shift that starts later than this one. */
    nextShift,
    restBeforeMinutes: before,
    restAfterMinutes: after,
    overlap,
    shortBefore,
    shortAfter,
    short: !overlap && (shortBefore || shortAfter),
  };
}
