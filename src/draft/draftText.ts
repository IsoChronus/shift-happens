import { MONTH_NAMES, shortMonths, weekdayOffset } from "../lib/calendar";
import { formatHours, hoursText } from "../lib/duration";
import type { GenerationReadiness, TimeOffSummary } from "../lib/generation";
import type { Weekday } from "../lib/ipc";
import {
  calendarMonthRange,
  localDateOrdinal,
  parseLocalDate,
} from "../lib/localDate";
import {
  MAX_SCHEDULE_DAYS,
  PERIOD_WEEKS,
  type PeriodWeeks,
} from "../lib/periods";
import { plural } from "../lib/text";
import { boardWeekStart } from "../schedule/boardWeeks";
import { periodLabelWithYear, type Period } from "../year/yearPlan";

/** Zero when either date is not a date or the end comes first. */
function daysIn({ start, end }: Period): number {
  const [first, last] = [parseLocalDate(start), parseLocalDate(end)];
  return first.ok && last.ok
    ? Math.max(
        0,
        localDateOrdinal(last.value) - localDateOrdinal(first.value) + 1,
      )
    : 0;
}

export const validPeriod = (period: Period) => {
  const days = daysIn(period);
  return days >= 1 && days <= MAX_SCHEDULE_DAYS;
};

/** The length on the switch, or null for any other range. */
export function lengthOf(period: Period): PeriodWeeks | null {
  const days = daysIn(period);
  return PERIOD_WEEKS.find((weeks) => weeks * 7 === days) ?? null;
}

/** The shortest board that holds the whole range, or null past six weeks. */
export function boardLength(
  period: Period,
  weekStart: Weekday,
  payPeriodStart: string | null,
): PeriodWeeks | null {
  const start = parseLocalDate(period.start);
  const days = daysIn(period);
  if (!start.ok || !days) return null;
  return (
    PERIOD_WEEKS.find((length) => {
      const first = boardWeekStart(length, weekStart, payPeriodStart);
      return weekdayOffset(start.value, first) + days <= length * 7;
    }) ?? null
  );
}

/** "May 2027" for a whole month, otherwise the dates. */
export function nameFor(period: Period): string {
  const month = period.start.slice(0, 7);
  const range = calendarMonthRange(month);
  return range.ok &&
    range.value.start_date === period.start &&
    range.value.end_date === period.end
    ? `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`
    : periodLabelWithYear(period);
}

// ---------- What goes in ----------

const MOST_NAMES = 5;

/** "Dev, Elena, Femi, Marcus" or "Dev, Elena, Femi, Marcus, Ana and 3 more".
 * The names are the short ones of the whole staff, because someone who is not
 * in this list can share a first name too. */
export function peopleList(
  people: readonly { readonly id: string; readonly display_name: string }[],
  staffNames: ReadonlyMap<string, string>,
): string {
  const names = people.map((p) => staffNames.get(p.id) ?? p.display_name);
  return names.length <= MOST_NAMES + 1
    ? names.join(", ")
    : `${names.slice(0, MOST_NAMES).join(", ")} and ${names.length - MOST_NAMES} more`;
}

/** "47 a week" or "41 to 47 a week". Null when no week lies fully inside. */
export function shiftsAWeek(weeks: GenerationReadiness["weeks"]) {
  const counts = weeks.filter((w) => w.complete).map((w) => w.shift_count);
  if (counts.length === 0) return null;
  const [low, high] = [Math.min(...counts), Math.max(...counts)];
  return low === high ? `${low} a week` : `${low} to ${high} a week`;
}

/** Two-week minimums are averaged here. Only Review can compare actual
 * shortfalls against the hours in each complete period. */
export function minimumsAgainstHours(ready: GenerationReadiness) {
  const { paid_minutes, employee_count, shift_minimum_employee_count } =
    ready.weekly_minimums;
  const whole = ready.weeks.filter((w) => w.complete);
  if (employee_count === 0 || paid_minutes === 0 || whole.length === 0)
    return null;
  const held = whole.map((w) => w.paid_minutes);
  const [low, high] = [Math.min(...held), Math.max(...held)];
  const inShifts =
    shift_minimum_employee_count > 0
      ? `. ${plural(shift_minimum_employee_count, "person has", "people have")} a minimum in shifts, not counted here`
      : "";
  const holds =
    low === high
      ? `The shifts provide ${formatHours(low)} per full workweek`
      : `The shifts provide ${hoursText(low)} to ${formatHours(high)} per full workweek`;
  return {
    belowAverage: low < paid_minutes,
    title: `Minimums average ${formatHours(paid_minutes)} a week`,
    detail: `${holds}${inShifts}`,
  };
}

const monthOf = (date: string) =>
  shortMonths[Number(date.slice(5, 7)) - 1] ?? "";

/** What the waiting requests outside these dates are about. */
export function requestsElsewhere(waiting: TimeOffSummary): string | null {
  const { entry_count, start_date, end_date } = waiting;
  if (entry_count === 0 || !start_date || !end_date) return null;
  const month = Number(start_date.slice(5, 7)) - 1;
  const oneMonth = start_date.slice(0, 7) === end_date.slice(0, 7);
  const [from, to] = [start_date.slice(0, 4), end_date.slice(0, 4)];
  const when = oneMonth
    ? `for ${MONTH_NAMES[month]} ${from}`
    : `between ${monthOf(start_date)} ${from} and ${monthOf(end_date)} ${to}`;
  return entry_count === 1
    ? `The request waiting is ${when}`
    : `The ${entry_count} requests waiting are all ${when}`;
}
