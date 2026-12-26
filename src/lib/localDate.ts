import { localValueError, type LocalValueResult } from "./localValueResult.ts";

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** A validated civil date in the inclusive range 0001-01-01..9999-12-31. */
export class LocalDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;

  private constructor(year: number, month: number, day: number) {
    this.year = year;
    this.month = month;
    this.day = day;
    Object.freeze(this);
  }

  static fromParts(
    year: number,
    month: number,
    day: number,
  ): LocalValueResult<LocalDate> {
    if (
      !Number.isInteger(year) ||
      year < 1 ||
      year > 9999 ||
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12 ||
      !Number.isInteger(day) ||
      day < 1 ||
      day > daysInMonth(year, month)
    ) {
      return localValueError(
        "invalid_date",
        "Use a valid date from 0001-01-01 through 9999-12-31.",
      );
    }
    return { ok: true, value: new LocalDate(year, month, day) };
  }
}

export function parseLocalDate(value: string): LocalValueResult<LocalDate> {
  if (value.length !== 10 || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) {
    return localValueError(
      "invalid_date",
      "Use a local date in YYYY-MM-DD format.",
    );
  }
  return LocalDate.fromParts(
    Number(value.slice(0, 4)),
    Number(value.slice(5, 7)),
    Number(value.slice(8, 10)),
  );
}

export function formatLocalDate(date: LocalDate): string {
  return `${String(date.year).padStart(4, "0")}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
}

function daysBeforeYear(year: number): number {
  const previous = year - 1;
  return (
    365 * previous +
    Math.floor(previous / 4) -
    Math.floor(previous / 100) +
    Math.floor(previous / 400)
  );
}

/** Zero-based Gregorian day index, with 0001-01-01 equal to zero. */
export function localDateOrdinal(date: LocalDate): number {
  let ordinal = daysBeforeYear(date.year) + date.day - 1;
  for (let month = 1; month < date.month; month += 1)
    ordinal += daysInMonth(date.year, month);
  return ordinal;
}

/** Signed number of days from one calendar date to another. */
export function daysBetween(from: string, to: string) {
  const a = parseLocalDate(from);
  const b = parseLocalDate(to);
  return a.ok && b.ok
    ? localDateOrdinal(b.value) - localDateOrdinal(a.value)
    : 0;
}

export function addLocalDays(
  date: LocalDate,
  days: number,
): LocalValueResult<LocalDate> {
  if (!Number.isSafeInteger(days)) {
    return localValueError(
      "invalid_day_offset",
      "The day offset must be a safe integer.",
    );
  }
  const ordinal = localDateOrdinal(date);
  const lastOrdinal = daysBeforeYear(10000) - 1;
  // Check the offset before adding so even a very large safe integer cannot overflow.
  if (days < -ordinal || days > lastOrdinal - ordinal) {
    return localValueError(
      "out_of_range",
      "Date arithmetic exceeds 0001-01-01 through 9999-12-31.",
    );
  }
  const target = ordinal + days;
  let firstYear = 1;
  let lastYear = 9999;
  while (firstYear < lastYear) {
    const midpoint = Math.ceil((firstYear + lastYear) / 2);
    if (daysBeforeYear(midpoint) <= target) firstYear = midpoint;
    else lastYear = midpoint - 1;
  }
  let dayOfYear = target - daysBeforeYear(firstYear);
  let month = 1;
  while (dayOfYear >= daysInMonth(firstYear, month)) {
    dayOfYear -= daysInMonth(firstYear, month);
    month += 1;
  }
  return LocalDate.fromParts(firstYear, month, dayOfYear + 1);
}

/** Sunday = 0, Monday = 1, ... Saturday = 6. */
export function localWeekday(date: LocalDate): Weekday {
  // 0001-01-01 was a Monday in the proleptic Gregorian calendar.
  return ((localDateOrdinal(date) + 1) % 7) as Weekday;
}

// Local weekday indexes start on Sunday. Both short and long labels use
// the same names, including in calendar views and date fields.
export const sundayFirst = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;
export const weekdayLabels: Record<(typeof sundayFirst)[number], string> = {
  sunday: "Sunday",
  monday: "Monday",
  tuesday: "Tuesday",
  wednesday: "Wednesday",
  thursday: "Thursday",
  friday: "Friday",
  saturday: "Saturday",
};

export const weekdayNames = sundayFirst.map((day) => weekdayLabels[day]);
export const shortWeekdays = weekdayNames.map((day) => day.slice(0, 3));
export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export const shortMonths = MONTH_NAMES.map((month) => month.slice(0, 3));

export function monthAndDay(date: LocalDate) {
  return `${shortMonths[date.month - 1]} ${date.day}`;
}

export function dateWithYear(date: LocalDate, withWeekday = false) {
  const day = withWeekday ? `${shortWeekdays[localWeekday(date)]}, ` : "";
  return `${day}${monthAndDay(date)}, ${date.year}`;
}

/** Display a wire-format civil date without timezone conversion: "Jan 10, 2027". */
export function displayLocalDate(value: string): string {
  const parsed = parseLocalDate(value);
  return parsed.ok ? dateWithYear(parsed.value) : "Invalid local date";
}

/** The same with its weekday: "Sun, Jan 10, 2027". */
export function displayFriendlyDate(value: string): string {
  const parsed = parseLocalDate(value);
  return parsed.ok ? dateWithYear(parsed.value, true) : "Invalid local date";
}

/** Month arithmetic stays civil; only the current clock uses native local getters. */
export function calendarMonthRange(month: string): LocalValueResult<{
  start_date: string;
  end_date: string;
}> {
  if (!/^[0-9]{4}-[0-9]{2}$/.test(month)) {
    return localValueError("invalid_date", "Choose a month in YYYY-MM format.");
  }
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  // Validates the year and month; every later day of a valid month is valid.
  const first = LocalDate.fromParts(year, monthNumber, 1);
  if (!first.ok) return first;
  return {
    ok: true,
    value: {
      start_date: `${month}-01`,
      end_date: `${month}-${daysInMonth(year, monthNumber)}`,
    },
  };
}

export function currentLocalCalendarMonth(clock: Date = new Date()): string {
  return `${String(clock.getFullYear()).padStart(4, "0")}-${String(clock.getMonth() + 1).padStart(2, "0")}`;
}

export function localToday(clock = new Date()): string {
  return (
    currentLocalCalendarMonth(clock) +
    "-" +
    String(clock.getDate()).padStart(2, "0")
  );
}

function shiftedDate(date: string, days: number, clip: boolean) {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return "";
  const moved = addLocalDays(parsed.value, days);
  if (moved.ok) return formatLocalDate(moved.value);
  if (!clip || moved.error.code !== "out_of_range") return "";
  return days < 0 ? "0001-01-01" : "9999-12-31";
}

/** Shift a wire-format civil date. Empty means invalid or outside the calendar. */
export function moveDate(date: string, days: number) {
  return shiftedDate(date, days, false);
}

/** Clip a display or lookup window to the supported calendar. */
export function windowDate(date: string, days: number) {
  return shiftedDate(date, days, true);
}

export function inclusiveEnd(endExclusive: string | null) {
  if (!endExclusive) return null;
  return moveDate(endExclusive, -1) || endExclusive;
}

/** First item on or after a date in ascending order. Use after for the
 * exclusive end index of an inclusive date range. */
export function dateBoundary<T>(
  items: readonly T[],
  dateOf: (item: T) => string,
  date: string,
  after = false,
) {
  let low = 0,
    high = items.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const day = dateOf(items[mid]!);
    if (day < date || (after && day === date)) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Look up inclusive spans in a sorted calendar, even when some days are hidden. */
export function calendarRange(dates: readonly string[]) {
  const index = new Map(dates.map((date, i) => [date, i]));
  const boundary = (date: string) =>
    index.get(date) ?? dateBoundary(dates, (day) => day, date);
  return (first: string, last: string) => {
    const end = index.get(last);
    return dates.slice(
      boundary(first),
      end === undefined ? boundary(last) : end + 1,
    );
  };
}
