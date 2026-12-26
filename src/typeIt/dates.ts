import { rangeWithYear, shortMonths, weekdayNames } from "../lib/calendar";
import {
  formatLocalDate,
  LocalDate,
  localWeekday,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import { daysBetween, monthDay } from "../inbox/words";
import { MONTH_WORDS } from "./words";

/** The open schedule's days, which decide what a date without a year means. */
export interface Span {
  readonly first: string;
  readonly last: string;
  readonly today: string;
}
export interface Days {
  readonly first: string;
  readonly last: string;
}
export type DateReading =
  | { readonly kind: "none" }
  | ({ readonly kind: "days" } & Days)
  | {
      readonly kind: "ask";
      readonly question: string;
      readonly choices: readonly Days[];
      /** The words asked about, which a choice replaces. */
      readonly at: readonly number[];
    }
  | { readonly kind: "problem"; readonly message: string };

/** A day as it was typed. The missing parts come from the schedule. */
interface DayRef {
  readonly date?: string;
  readonly year?: number;
  readonly month?: number;
  readonly day?: number;
  readonly weekday?: number;
  readonly next?: boolean;
}
interface DateItem {
  readonly start: DayRef;
  readonly end: DayRef | null;
  readonly at: readonly number[];
}

export const WEEKDAY_WORDS: ReadonlyMap<string, number> = new Map(
  [
    ["sun", "sunday"],
    ["mon", "monday"],
    ["tue", "tues", "tuesday"],
    ["wed", "weds", "wednesday"],
    ["thu", "thur", "thurs", "thursday"],
    ["fri", "friday"],
    ["sat", "saturday"],
  ].flatMap((words, i) => words.map((word) => [word, i] as const)),
);
export const RELATIVE_WORDS: ReadonlyMap<string, number> = new Map([
  ["yesterday", -1],
  ["today", 0],
  ["tomorrow", 1],
  ["tmrw", 1],
]);
export const RANGE_WORDS: ReadonlySet<string> = new Set([
  "-",
  "to",
  "through",
  "thru",
  "until",
  "till",
  "til",
]);
export const DATE_WORDS: readonly string[] = [
  ...MONTH_WORDS.keys(),
  ...WEEKDAY_WORDS.keys(),
  ...RELATIVE_WORDS.keys(),
  "this",
  "next",
  ...[...RANGE_WORDS].filter((word) => word !== "-"),
];

/** The longest stretch a typed end day may run on into the next month. */
const LONGEST_CARRY = 21;
/** The same for "dec 14 to jan 10". "feb 5 to jan 8" is more likely a slip. */
const LONGEST_CARRY_WITH_MONTH = 183;

function dayNumber(key: string | null) {
  const day = Number(/^(\d{1,2})(?:st|nd|rd|th)?$/.exec(key ?? "")?.[1] ?? 0);
  return day >= 1 && day <= 31 ? day : null;
}

/** What a word means in this schedule besides a date. */
interface OtherMeanings {
  /** Tells the month May from a May. */
  readonly isPerson: (key: string) => boolean;
  /** Tells a shift called "5" from the 5th. */
  readonly isShift: (key: string) => boolean;
  /** Tells the shift time 2000 from the year. */
  readonly isClock: (key: string) => boolean;
}

/** Every year in the schedule wins over a matching shift clock, including
 * the middle year when a 370-day schedule crosses two New Years. */
export function isDateYear(
  word: string,
  first: string,
  last: string,
  isClock: (word: string) => boolean,
) {
  return (
    (/^\d{4}$/.test(word) &&
      word >= first.slice(0, 4) &&
      word <= last.slice(0, 4)) ||
    (/^(19|20)\d{2}$/.test(word) && !isClock(word))
  );
}

/**
 * Every date in the text. `keyAt` is null outside the text and for words that
 * already belong to a name.
 */
export function readDateItems(
  keyAt: (index: number) => string | null,
  length: number,
  span: Span,
  { isPerson, isShift, isClock }: OtherMeanings,
): readonly DateItem[] {
  const months = new Set(datesIn(span).map((date) => Number(date.slice(5, 7))));
  function monthAt(i: number) {
    const key = keyAt(i);
    const month = key === null ? undefined : MONTH_WORDS.get(key);
    if (key === null || month === undefined) return null;
    return !months.has(month) && isPerson(key) ? null : month;
  }
  function yearAt(i: number) {
    const key = keyAt(i);
    return key !== null && isDateYear(key, span.first, span.last, isClock)
      ? Number(key)
      : null;
  }
  interface TypedDay {
    readonly ref: DayRef;
    readonly end: number;
  }
  /** The same day with its year, when it has a month and the year is next. */
  function withYear(ref: DayRef, end: number): TypedDay {
    const year =
      ref.month === undefined || ref.year !== undefined ? null : yearAt(end);
    return year === null
      ? { ref, end }
      : { ref: { ...ref, year }, end: end + 1 };
  }
  /** A day without a weekday. */
  function plainDayAt(i: number): TypedDay | null {
    const key = keyAt(i);
    if (key === null) return null;
    const relative = RELATIVE_WORDS.get(key);
    if (relative !== undefined)
      return { ref: { date: moveDate(span.today, relative) }, end: i + 1 };
    if (/^\d{4}-\d{2}-\d{2}$/.test(key))
      return parseLocalDate(key).ok ? { ref: { date: key }, end: i + 1 } : null;
    const slash = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(key);
    if (slash) {
      const [, month, day, year] = slash;
      return withYear(
        {
          month: Number(month),
          day: Number(day),
          ...(year ? { year: Number(year.padStart(4, "20")) } : {}),
        },
        i + 1,
      );
    }
    const month = monthAt(i);
    if (month !== null) {
      const day = dayNumber(keyAt(i + 1));
      return day === null ? null : withYear({ month, day }, i + 2);
    }
    const day = dayNumber(key);
    if (day === null) return null;
    const after = monthAt(i + 1);
    // In "5 jan 9" the month belongs to the 9.
    return after !== null &&
      (dayNumber(keyAt(i + 2)) === null || monthAt(i + 3) !== null)
      ? withYear({ month: after, day }, i + 2)
      : { ref: { day }, end: i + 1 };
  }
  function dayAt(i: number): TypedDay | null {
    const key = keyAt(i);
    if (key === null) return null;
    const plain = plainDayAt(i);
    if (plain) {
      const { ref, end } = plain;
      // "jan 21 thu" is one day said twice. In "5 tue 6" Tuesday is the 6th.
      const weekday = WEEKDAY_WORDS.get(keyAt(end) ?? "");
      return weekday === undefined ||
        ref.day === undefined ||
        (ref.month === undefined && isShift(key)) ||
        plainDayAt(end + 1)?.ref.day !== undefined
        ? plain
        : withYear({ ...ref, weekday }, end + 1);
    }
    const isNext = key === "next";
    const at = isNext || key === "this" ? i + 1 : i;
    const weekday = WEEKDAY_WORDS.get(keyAt(at) ?? "");
    if (weekday === undefined) return null;
    const rest = plainDayAt(at + 1);
    if (isNext) {
      // A day after "next Mon" qualifies that Monday. Leave a standalone
      // position code such as "5" for the shift parser.
      return rest &&
        (rest.ref.month !== undefined || !isShift(keyAt(at + 1) ?? ""))
        ? { ref: { ...rest.ref, weekday, next: true }, end: rest.end }
        : { ref: { weekday, next: true }, end: at + 1 };
    }
    return rest?.ref.day !== undefined
      ? { ref: { ...rest.ref, weekday }, end: rest.end }
      : { ref: { weekday }, end: at + 1 };
  }
  /** "jan 5-8, 2027" and "dec 30 to jan 2, 2027" say one year for both days. */
  function withSharedYear(start: DayRef, last: TypedDay) {
    const { month, day = 0 } = start;
    const end = last.ref;
    if (month === undefined || start.year !== undefined || !end.day)
      return { start, stop: last.end };
    const year = end.month === undefined ? yearAt(last.end) : end.year;
    if (year === null || year === undefined) return { start, stop: last.end };
    const endMonth = end.month ?? (end.day < day ? (month % 12) + 1 : month);
    return {
      start: { ...start, year: endMonth < month ? year - 1 : year },
      stop: end.month === undefined ? last.end + 1 : last.end,
    };
  }
  const items: DateItem[] = [];
  for (let i = 0; i < length;) {
    const start = dayAt(i);
    if (!start) {
      i++;
      continue;
    }
    const between = keyAt(start.end);
    const end =
      between !== null && RANGE_WORDS.has(between)
        ? dayAt(start.end + 1)
        : null;
    const { start: first, stop } = end
      ? withSharedYear(start.ref, end)
      : { start: start.ref, stop: start.end };
    items.push({
      start: first,
      end: end?.ref ?? null,
      at: Array.from({ length: stop - i }, (_, n) => i + n),
    });
    i = stop;
  }
  return items;
}

const weekdayOf = (date: string) => {
  const parsed = parseLocalDate(date);
  return parsed.ok ? localWeekday(parsed.value) : 0;
};
/** "Next Monday" refers to the following Sunday–Saturday week. */
export function nextWeekday(today: string, weekday: number) {
  return moveDate(today, 7 - weekdayOf(today) + weekday);
}
const isInside = ({ first, last }: Days, date: string) =>
  first <= date && date <= last;
function datesIn({ first, last }: Days): readonly string[] {
  return Array.from({ length: daysBetween(first, last) + 1 }, (_, i) =>
    moveDate(first, i),
  );
}
function dateOf(year: number, month: number, day: number) {
  const date = LocalDate.fromParts(year, month, day);
  return date.ok ? formatLocalDate(date.value) : null;
}

type Found =
  | { readonly dates: readonly string[]; readonly question?: string }
  | { readonly problem: string };
const one = (date: string): Found =>
  date ? { dates: [date] } : { problem: "That date can’t be used." };

function noSuchDay(month: number, day: number): Found {
  const name = shortMonths[month - 1];
  return {
    problem: `There is no ${name ? `${name} ${day}` : `month ${month}`}.`,
  };
}

/** "Jan 15 is a Friday, not a Thursday." */
function wrongWeekday(date: string, weekday: number) {
  return `${monthDay(date)} is a ${weekdayNames[weekdayOf(date)]}, not a ${weekdayNames[weekday]}.`;
}

/** The day a single date means in this schedule, or the ones it could. */
function findDay(ref: DayRef, span: Span): Found {
  const { weekday, day, month, year } = ref;
  if (ref.next && weekday !== undefined) {
    const date = nextWeekday(span.today, weekday);
    if (
      date &&
      ((ref.date !== undefined && ref.date !== date) ||
        (day !== undefined && day !== Number(date.slice(8))) ||
        (month !== undefined && month !== Number(date.slice(5, 7))) ||
        (year !== undefined && year !== Number(date.slice(0, 4))))
    )
      return {
        problem: `Next ${weekdayNames[weekday]} is ${rangeWithYear(date, date)}.`,
      };
    return one(date);
  }
  if (ref.date !== undefined) return one(ref.date);
  if (day === undefined)
    return weekday === undefined
      ? { problem: "That date can’t be used." }
      : findWeekday(weekday, span);
  let dates: readonly string[];
  if (month === undefined) {
    dates = datesIn(span).filter((date) => Number(date.slice(8)) === day);
    if (dates.length === 0)
      return {
        problem: `There is no day ${day} in ${rangeWithYear(span.first, span.last)}.`,
      };
  } else {
    const years: number[] = [];
    if (ref.year === undefined) {
      // Include every schedule year and both nearby years for outside dates.
      const firstYear = Number(span.first.slice(0, 4));
      const lastYear = Math.max(firstYear + 1, Number(span.last.slice(0, 4)));
      for (let year = firstYear; year <= lastYear; year++) years.push(year);
      years.push(firstYear - 1);
    } else years.push(ref.year);
    const all = years.flatMap((year) => dateOf(year, month, day) ?? []);
    if (all.length === 0) return noSuchDay(month, day);
    const inside = all.filter((date) => isInside(span, date));
    // Outside the schedule, the nearest year is the one that was meant.
    const away = (date: string) => Math.abs(daysBetween(span.first, date));
    dates =
      inside.length > 0
        ? inside
        : [all.reduce((a, b) => (away(b) < away(a) ? b : a))];
  }
  if (weekday !== undefined) {
    const same = dates.filter((date) => weekdayOf(date) === weekday);
    if (same.length === 0) {
      const [date] = dates;
      const near = [-3, -2, -1, 1, 2, 3]
        .map((days) => moveDate(date!, days))
        .filter((other) => other && weekdayOf(other) === weekday);
      return {
        dates: [date!, ...near],
        question: `${wrongWeekday(date!, weekday)} Which day?`,
      };
    }
    dates = same;
  }
  return dates.length === 1 ? { dates } : { dates, question: "Which day?" };
}

function findWeekday(weekday: number, span: Span): Found {
  const name = weekdayNames[weekday]!;
  const { today } = span;
  const ahead = (weekday - weekdayOf(today) + 7) % 7;
  if (ahead === 0 && isInside(span, today)) {
    const later = moveDate(today, 7);
    return isInside(span, later)
      ? { dates: [today, later], question: `Today or next ${name}?` }
      : one(today);
  }
  const date = moveDate(today, ahead || 7);
  if (isInside(span, date)) return one(date);
  const dates = datesIn(span).filter((day) => weekdayOf(day) === weekday);
  if (dates.length === 0)
    return {
      problem: `There is no ${name} in ${rangeWithYear(span.first, span.last)}.`,
    };
  return dates.length === 1 ? { dates } : { dates, question: `Which ${name}?` };
}

/** The end of a range, counted on from its first day. */
function findEnd(ref: DayRef, first: string, span: Span): Found {
  const backwards = { problem: "The last day is before the first." };
  let date: string | null;
  if (ref.day === undefined || ref.next) {
    if (ref.weekday === undefined || ref.next) {
      const found = findDay(ref, span);
      if ("problem" in found || found.dates.length !== 1) return found;
      date = found.dates[0]!;
    } else {
      const ahead = (ref.weekday - weekdayOf(first) + 7) % 7;
      return one(moveDate(first, ahead || 7));
    }
  } else {
    let year = ref.year ?? Number(first.slice(0, 4));
    const firstMonth = Number(first.slice(5, 7));
    let month = ref.month ?? firstMonth;
    // Resolve the year before checking whether February has a 29th.
    const carry =
      ref.year === undefined &&
      (month < firstMonth ||
        (month === firstMonth && ref.day < Number(first.slice(8))));
    if (carry) {
      if (ref.month !== undefined) year++;
      else if (month === 12) {
        year++;
        month = 1;
      } else month++;
    }
    date = dateOf(year, month, ref.day);
    if (date === null) return noSuchDay(month, ref.day);
    const longest =
      ref.month === undefined ? LONGEST_CARRY : LONGEST_CARRY_WITH_MONTH;
    if (carry && daysBetween(first, date) > longest) return backwards;
  }
  if (date < first) return backwards;
  if (ref.weekday !== undefined && weekdayOf(date) !== ref.weekday)
    return { problem: wrongWeekday(date, ref.weekday) };
  return one(date);
}

/**
 * "jan 21", "jan 21-22", "jan 30 to feb 2": what a choice writes. The years are
 * added when the days would be read as others without them, as in a schedule
 * that has two of the same date.
 */
export function typedDays({ first, last }: Days, span: Span) {
  const refOf = (date: string): DayRef => ({
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8)),
  });
  const isOnly = (found: Found, date: string) =>
    !("problem" in found) &&
    found.dates.length === 1 &&
    found.dates[0] === date;
  const isClear =
    isOnly(findDay(refOf(first), span), first) &&
    (first === last || isOnly(findEnd(refOf(last), first, span), last));
  const typed = (date: string) =>
    monthDay(date).toLowerCase() + (isClear ? "" : ` ${date.slice(0, 4)}`);
  if (first === last) return typed(first);
  return isClear && first.slice(0, 7) === last.slice(0, 7)
    ? `${typed(first)}-${Number(last.slice(8))}`
    : `${typed(first)} to ${typed(last)}`;
}

/** The start of a range whose end says more, as in "21 to jan 23". */
function findStart(ref: DayRef, last: string): Found {
  for (let back = 0; back <= LONGEST_CARRY; back++) {
    const date = moveDate(last, -back);
    if (!date) break;
    if (
      ref.day === undefined
        ? back > 0 && weekdayOf(date) === ref.weekday
        : Number(date.slice(8)) === ref.day &&
          (ref.weekday === undefined || weekdayOf(date) === ref.weekday)
    )
      return one(date);
  }
  return { problem: "The last day is before the first." };
}

function readItem({ start, end, at }: DateItem, span: Span): DateReading {
  // In "Fri to Jan 1" count back from each possible Jan 1. An explicit
  // "next Fri" always means the Friday of next week.
  const isFixed = (ref: DayRef) =>
    ref.month !== undefined || ref.date !== undefined || ref.next === true;
  const reverse = end !== null && !isFixed(start) && isFixed(end);
  const found = findDay(reverse ? end : start, span);
  if ("problem" in found) return { kind: "problem", message: found.problem };
  const ranges: Days[] = [];
  let question = found.question;
  for (const date of found.dates) {
    const other = !end
      ? one(date)
      : reverse
        ? findStart(start, date)
        : findEnd(end, date, span);
    if ("problem" in other) {
      if (found.dates.length === 1)
        return { kind: "problem", message: other.problem };
      continue;
    }
    question ??= other.question;
    for (const match of other.dates) {
      const first = reverse ? match : date;
      const last = reverse ? date : match;
      if (last >= first) ranges.push({ first, last });
    }
  }
  const [only] = ranges;
  if (!only)
    return { kind: "problem", message: "The last day is before the first." };
  return ranges.length === 1 && question === undefined
    ? { kind: "days", ...only }
    : {
        kind: "ask",
        question: question ?? "Which days?",
        choices: ranges.slice(0, 8),
        at,
      };
}

/** What all typed dates mean together. */
export function readDates(items: readonly DateItem[], span: Span): DateReading {
  const [only] = items;
  if (!only) return { kind: "none" };
  const read: Days[] = [];
  for (const item of items) {
    const before = read.at(-1);
    // "jan 21, 22": the 22nd of the same month.
    const isBare =
      !item.end && item.start.day !== undefined && !("month" in item.start);
    if (before && isBare) {
      const found = findEnd(item.start, before.last, span);
      if (!("problem" in found) && found.dates.length === 1) {
        const [date] = found.dates;
        read.push({ first: date!, last: date! });
        continue;
      }
    }
    const reading = readItem(item, span);
    if (reading.kind !== "days") return reading;
    read.push(reading);
  }
  const days = [...read].sort((a, b) => a.first.localeCompare(b.first));
  const merged: { first: string; last: string }[] = [];
  for (const day of days) {
    const prev = merged.at(-1);
    // Coalesce overlapping, duplicate, or adjacent runs before asking which first.
    if (prev && day.first <= moveDate(prev.last, 1)) {
      if (day.last > prev.last) prev.last = day.last;
    } else {
      merged.push({ first: day.first, last: day.last });
    }
  }
  if (merged.length > 1)
    return {
      kind: "ask",
      question: "Those days are not next to each other. Which first?",
      choices: merged.slice(0, 8),
      at: items.flatMap(({ at }) => at),
    };
  return { kind: "days", ...merged[0]! };
}
