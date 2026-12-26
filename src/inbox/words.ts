import {
  dayTitle as dayText,
  monthDay,
  MONTH_NAMES,
  rangeWithYear,
  weekdayNames,
} from "../lib/calendar";
import { daysBetween, localWeekday, parseLocalDate } from "../lib/localDate";

export { daysBetween, dayText, monthDay };

/** "Thursday, December 24" */
export function longDay(date: string) {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return date;
  const { month, day } = parsed.value;
  return `${weekdayNames[localWeekday(parsed.value)]}, ${MONTH_NAMES[month - 1]} ${day}`;
}

/** "Sunday" */
export function weekdayText(date: string) {
  const parsed = parseLocalDate(date);
  return parsed.ok ? weekdayNames[localWeekday(parsed.value)]! : date;
}

/** "Tue Jan 5", or "Fri Jan 22 – Mon Jan 25" */
export function rangeText(first: string, last: string) {
  return first === last
    ? dayText(first)
    : `${dayText(first)} – ${dayText(last)}`;
}

function listOf(items: readonly string[], word: "and" | "or") {
  return items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} ${word} ${items.at(-1)!}`;
}
/** "a", "a and b", "a, b and c" */
export const andList = (items: readonly string[]) => listOf(items, "and");
/** "a", "a or b", "a, b or c" */
export const orList = (items: readonly string[]) => listOf(items, "or");

/** Sorted dates, naming a month once: "Jan 21 and 22", "Jan 30 and Feb 1".
 * Only consecutive dates form a continuous range. */
export function datesText(dates: readonly string[]) {
  const days = [...new Set(dates)].sort();
  if (!days.length) return "";
  const first = days[0]!;
  const last = days.at(-1)!;
  if (days.length === 1) return dayText(first);
  const crossesYear = first.slice(0, 4) !== last.slice(0, 4);
  const label = (date: string) =>
    crossesYear ? rangeWithYear(date, date) : monthDay(date);
  if (days.length > 4)
    return daysBetween(first, last) + 1 === days.length
      ? `${label(first)} to ${label(last)}`
      : `across ${days.length} dates between ${label(first)} and ${label(last)}`;
  if (crossesYear) return andList(days.map(label));
  return andList(
    days.map((date, i) =>
      i > 0 && days[i - 1]!.slice(0, 7) === date.slice(0, 7)
        ? String(Number(date.slice(8)))
        : monthDay(date),
    ),
  );
}

const numberWords = [
  "no",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];
/** "Two" at the start of a card title; digits from eleven on. */
export function countWord(count: number) {
  const word = numberWords[count];
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : String(count);
}
