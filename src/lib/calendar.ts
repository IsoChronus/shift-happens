import {
  localWeekday,
  monthAndDay,
  parseLocalDate,
  shortWeekdays,
  sundayFirst,
  type LocalDate,
} from "./localDate";
import type { Weekday } from "./ipc";

export {
  MONTH_NAMES,
  shortMonths,
  shortWeekdays,
  sundayFirst,
  weekdayLabels,
  weekdayNames,
} from "./localDate";

export function weekdayOffset(date: LocalDate, start: Weekday) {
  return (localWeekday(date) - sundayFirst.indexOf(start) + 7) % 7;
}

// Coverage forms start on Monday.
export const mondayFirst = [...sundayFirst.slice(1), sundayFirst[0]] as const;

/** "Dec 6" */
export function monthDay(value: string, fallback = value) {
  const date = parseLocalDate(value);
  return date.ok ? monthAndDay(date.value) : fallback;
}

/** "Sat Jan 9" */
export function dayTitle(value: string) {
  const date = parseLocalDate(value);
  if (!date.ok) return value;
  return `${shortWeekdays[localWeekday(date.value)]} ${monthAndDay(date.value)}`;
}

/** A range without a surrounding calendar. Show a shared year just once. */
export function rangeWithYear(
  start: string,
  end: string,
  label: (date: string) => string = monthDay,
) {
  const first = start.slice(0, 4);
  const last = end.slice(0, 4);
  if (start === end) return `${label(start)}, ${first}`;
  const from = first === last ? label(start) : `${label(start)}, ${first}`;
  return `${from} – ${label(end)}, ${last}`;
}
