import { andList, countWord, dayText, rangeText } from "../inbox/words";
import {
  assignmentsInRange,
  boardShiftClock,
  isOpen,
  positionLabel,
  shiftClock,
} from "../lib/board";
import { rangeWithYear } from "../lib/calendar";
import { shiftBeforeDate } from "../lib/localDateTime";
import {
  planChoiceDetails,
  planChoiceLabel,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { shiftPlace } from "../schedule/editSentence";
import { typedDays, type Days } from "./dates";
import type { Book, Meaning, Verb } from "./parse";
import { rewrite } from "./words";

/**
 * Decides what a typed line asks for in the open schedule. Anything missing or
 * with two meanings becomes a question with choices, never a guess. A choice
 * is only the text that says it clearly, so the field always tells everything.
 */

export type Choice = { readonly label: string } & (
  { readonly text: string } | { readonly scheduleId: string }
);
export type Action =
  | { readonly kind: "go"; readonly date: string }
  | { readonly kind: "person"; readonly id: string }
  | {
      readonly kind: "assign";
      readonly id: string;
      readonly row: Assignment;
      /** Who has the shift now. */
      readonly from: string | null;
    }
  | ({ readonly kind: "off"; readonly id: string } & Days)
  | { readonly kind: "sick"; readonly id: string; readonly row: Assignment }
  | {
      readonly kind: "open";
      readonly rows: readonly Assignment[];
      readonly locked: readonly Assignment[];
    }
  | {
      readonly kind: "swap";
      readonly first: Assignment;
      readonly second: Assignment;
    };
export interface Reading {
  /** What Enter would do. Null while something is unclear. */
  readonly action: Action | null;
  /** The question, or what is missing. Empty when the action says it all. */
  readonly message: string;
  readonly choices: readonly Choice[];
  /** Offer the people who can work this shift as choices. */
  readonly rank: { readonly row: Assignment; readonly text: string } | null;
  /** Nothing here is a name, shift or day, so it may be a page. */
  readonly isOther: boolean;
  /** A word was not understood, so it may be part of a page's name. */
  readonly isUnknown: boolean;
  readonly who: string | null;
  readonly what: string | null;
  readonly when: string | null;
  /** The people and days it is about, for the board. */
  readonly people: readonly string[];
  readonly days: Days | null;
}

/** Why nothing can be changed, for a schedule that is final or archived. */
export interface ReadOnly {
  readonly text: string;
  /** A call-off can still be opened. It asks to reopen the schedule first. */
  readonly callOff: boolean;
}

const MOST_CHOICES = 8;
/** What a question has room for. */
const shown = <T>(items: readonly T[]) => items.slice(0, MOST_CHOICES);
const verbLabel: Record<Verb, string> = {
  off: "Time off",
  sick: "Call-off",
  open: "Mark open",
  swap: "Swap",
};

export const codeAndClock = (row: Assignment) =>
  `${positionLabel(row)} ${boardShiftClock(row)}`;

function samePositionAndTime(a: Assignment, b: Assignment) {
  return (
    a.shift_position_id === b.shift_position_id &&
    a.actual_start_datetime === b.actual_start_datetime &&
    a.actual_end_datetime === b.actual_end_datetime
  );
}

function sameWork(a: Assignment, b: Assignment) {
  return (
    samePositionAndTime(a, b) && a.shift_template_id === b.shift_template_id
  );
}

/** Only unlocked openings on the same coverage line share a choice. Extras
 * have their own IDs, even when they use the same position and clocks. */
function openLine(row: Assignment) {
  return JSON.stringify([
    row.schedule_date,
    row.shift_position_id,
    row.shift_template_id,
    row.coverage_item_id,
    row.coverage_item_id === null ? row.id : null,
    row.actual_start_datetime,
    row.actual_end_datetime,
  ]);
}

/** A choice names the holder (when staffed), position, date and any
 * distinguishing clocks. A shared raw code can itself be a board label. */
export function shiftChoices(rows: readonly Assignment[], book: Book) {
  const byWords = new Map<string, Assignment>();
  let ambiguous = false;
  const key = (
    row: Assignment,
    name: string,
    holder = row.assigned_employee_id,
  ) =>
    JSON.stringify([
      holder,
      row.schedule_date,
      row.actual_start_datetime,
      row.actual_end_datetime,
      name,
    ]);
  for (const row of rows) {
    const { typed } = book.callsOf(row);
    const id = key(row, typed);
    if (!typed) ambiguous = true;
    else if (!byWords.has(id)) byWords.set(id, row);
  }
  const count = byWords.size;
  // Re-reading the choice starts with the whole day. Its wording might also
  // match a row hidden by an earlier qualifier, or a different raw code.
  const holder = rows[0]?.assigned_employee_id;
  const hasOpen = rows.some(isOpen);
  const relevant =
    holder && rows.every((row) => row.assigned_employee_id === holder)
      ? (book.roster.byPerson.get(holder) ?? [])
      : book.roster.rows;
  for (const date of new Set(rows.map((row) => row.schedule_date))) {
    for (const row of assignmentsInRange(relevant, date, date)) {
      const { code, typed } = book.callsOf(row);
      for (const name of code === typed ? [typed] : [code, typed]) {
        const id = key(row, name);
        const other = byWords.get(id);
        if (
          other &&
          other.id !== row.id &&
          (!isOpen(row) || (!row.locked && openLine(row) !== openLine(other)))
        )
          byWords.delete(id);
        // An open target has no "from" name. Its words must identify one
        // position even if a second position is staffed or locked.
        if (hasOpen && (!isOpen(row) || row.locked)) {
          const open = key(row, name, null);
          const target = byWords.get(open);
          if (target && target.shift_position_id !== row.shift_position_id)
            byWords.delete(open);
        }
      }
    }
  }
  const choices = [...byWords.values()];
  return {
    choices,
    notice:
      ambiguous || choices.length < count
        ? "For shifts with the same name and time, select the shift on the board."
        : "",
  };
}

/** A choice must select the same shift when read again. Look up the times
 * behind both raw codes and qualified names once per day of choices. */
export function shiftWordsFor(book: Book) {
  type Time = { offset: number | null; clock: string | null };
  const days = new Map<string, Map<string, Time>>();
  return (row: Assignment) => {
    const date = row.schedule_date;
    let times = days.get(date);
    if (!times) {
      times = new Map<string, Time>();
      for (const other of assignmentsInRange(book.roster.rows, date, date)) {
        const { code, typed } = book.callsOf(other);
        const offset = other.coverage_start_offset_snapshot;
        const clock = shiftClock(other);
        for (const name of code === typed ? [typed] : [code, typed]) {
          const time = times.get(name);
          if (!time) times.set(name, { offset, clock });
          else {
            if (time.offset !== offset) time.offset = null;
            if (time.clock !== clock) time.clock = null;
          }
        }
      }
      days.set(date, times);
    }
    const { typed, label } = book.callsOf(row);
    const code = typed === label ? positionLabel(row).toLowerCase() : typed;
    const time = times.get(typed)!;
    if (time.offset !== null && time.clock !== null) return code;
    // Separate the position from its clock. "T3 0900-1730" can itself be
    // a template name that selects a different shift in the same position.
    const clock = `${row.shift_start_snapshot}-${row.shift_end_snapshot}`;
    return `${code} +${row.coverage_start_offset_snapshot}d ${clock}`;
  };
}
/** "M on Thu Jan 21 and M on Fri Jan 22", or a count when there are many. */
export function shiftList(rows: readonly Assignment[]) {
  if (rows.length <= 4) return andList(rows.map(shiftPlace));
  return `${rows.length} shifts from ${dayText(rows[0]!.schedule_date)} to ${dayText(rows.at(-1)!.schedule_date)}`;
}
/** The first of each kind, in the same order. */
function distinct<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const first = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    if (!first.has(key)) first.set(key, item);
  }
  return [...first.values()];
}

export function resolve(
  meaning: Meaning,
  book: Book,
  others: readonly Schedule[],
  readOnly: ReadOnly | null = null,
): Reading {
  const { tokens, names, clocks, dates } = meaning;
  const calls = meaning.calls.map(({ name }) => name);
  const [clock = null] = clocks;
  const { rows } = book.roster;
  const days: Days | null =
    dates.kind === "days" ? { first: dates.first, last: dates.last } : null;
  const known = names.flatMap(({ ids }) => (ids.length === 1 ? ids : []));
  const verbs = [...new Set(meaning.verbs.map(({ verb }) => verb))];
  const [verb] = verbs;
  const hasShift = calls.length > 0 || clock !== null;
  const when = days ? typedDays(days, book) : "";
  const isOneDay = days !== null && days.first === days.last;
  const typed = (id: string) => book.person(id).typed;
  const label = (id: string) => book.person(id).label;

  /** A shift the way the board writes it, or the words as they were typed. */
  const shiftText = (() => {
    if (!hasShift) return "";
    const words = calls.map((name) => book.codes.get(name) ?? `${name} shift`);
    if (clock) {
      if (clock.offset !== null) words.push(`+${clock.offset}d`);
      words.push(clock.end ? `${clock.start}–${clock.end}` : clock.start);
    }
    return words.join(" ");
  })();

  const base = {
    action: null,
    message: "",
    choices: [],
    rank: null,
    isOther: false,
    isUnknown: false,
    who:
      names.length > 0 && known.length === names.length
        ? andList(known.map(label))
        : null,
    what: verb ? verbLabel[verb] : shiftText || null,
    when: days ? rangeText(days.first, days.last) : null,
    people: known,
    days,
  } satisfies Reading;
  const ask = (
    message: string,
    choices: readonly Choice[] = [],
    more: Partial<Reading> = {},
  ): Reading => ({
    ...base,
    message,
    choices: shown(choices),
    ...more,
  });
  const act = (action: Action, more: Partial<Reading> = {}): Reading => ({
    ...base,
    action,
    ...more,
  });
  const say = (...words: readonly string[]) => words.filter(Boolean).join(" ");
  function askShift(
    question: string,
    shifts: readonly Assignment[],
    offer: (row: Assignment) => Choice,
    all?: Choice,
  ) {
    const { choices, notice } = shiftChoices(shifts, book);
    const options = choices.slice(0, MOST_CHOICES - (all ? 1 : 0)).map(offer);
    if (all) options.push(all);
    return ask(say(options.length ? question : "", notice), options);
  }
  /** The full name in place of typed words. "Hana's T4" still says who gives
   * the shift away. */
  function fullName(at: readonly number[], name: string) {
    const isGiver =
      !verb &&
      tokens[at.at(-1)!]!.possessive &&
      tokens[at[0]! - 1]?.key !== "from";
    return rewrite(tokens, at, isGiver ? `from ${name}` : name);
  }

  const fitsClock = (row: Assignment, time = clock) =>
    time !== null &&
    (time.offset === null ||
      row.coverage_start_offset_snapshot === time.offset) &&
    row.shift_start_snapshot === time.start &&
    (time.end === null || row.shift_end_snapshot === time.end);
  const fitsShift = (row: Assignment) =>
    (!clock || fitsClock(row)) && calls.every((name) => fitsCall(row, name));
  function fitsCall(row: Assignment, name: string) {
    const { code, label, typed, all } = book.callsOf(row);
    return book.codes.has(name)
      ? code === name || label === name || typed === name
      : all.has(name);
  }
  const during = ({ first, last }: Days) =>
    assignmentsInRange(rows, first, last);
  const holds = (id: string) => (row: Assignment) =>
    !isOpen(row) && row.assigned_employee_id === id;
  /** Today, or the day of this schedule that is closest to it. */
  const nearest =
    book.today < book.first
      ? book.first
      : book.today > book.last
        ? book.last
        : book.today;
  /** Shifts to offer when the day is missing: the coming ones, if any. */
  function coming(all: readonly Assignment[]) {
    const next = all.filter((row) => !shiftBeforeDate(row, book.today));
    return next.length > 0 ? next : all;
  }
  const shiftWords = shiftWordsFor(book);
  const dayOf = (row: Assignment) =>
    typedDays({ first: row.schedule_date, last: row.schedule_date }, book);
  const exampleDay = typedDays({ first: nearest, last: nearest }, book);

  function outside(): Reading | null {
    if (!days || (days.last >= book.first && days.first <= book.last))
      return null;
    const elsewhere = others.filter(
      ({ start_date, end_date }) =>
        start_date <= days.last && days.first <= end_date,
    );
    const details = planChoiceDetails(elsewhere);
    return ask(
      `${isOneDay ? "That date is" : "Those dates are"} outside ${rangeWithYear(book.first, book.last)}.`,
      elsewhere.map((plan) => ({
        label: `Open ${planChoiceLabel(plan, details.get(plan.id))}`,
        scheduleId: plan.id,
      })),
      { when: rangeWithYear(days.first, days.last, dayText) },
    );
  }
  const notActive = (id: string) =>
    book.person(id).active
      ? null
      : ask(`${label(id)} is not on the active staff list.`);
  /** Names that were taken for another word come first. */
  function whoChoices(ids: readonly string[], rest: string): Choice[] {
    return [...new Set([...meaning.alsoNames, ...ids])].map((id) => ({
      label: label(id),
      text: say(typed(id), rest),
    }));
  }
  const holders = (shifts: readonly Assignment[]) =>
    shifts.flatMap((row) =>
      isOpen(row) ? [] : (row.assigned_employee_id ?? []),
    );

  function timeOff(): Reading {
    const [id] = known;
    if (id === undefined)
      return ask(
        "Who is off?",
        whoChoices(days ? holders(during(days)) : [], say("off", when)),
      );
    if (names.length > 1)
      return ask(
        "One person at a time. Who is off?",
        known.map((one) => ({
          label: label(one),
          text: say(typed(one), "off", when),
        })),
      );
    const inactive = notActive(id);
    if (inactive) return inactive;
    if (calls.length > 0 || meaning.take)
      return ask("Time off, or only the shift?", [
        { label: "Time off", text: say(typed(id), "off", when) },
        {
          label: hasShift ? `Open ${shiftText}` : "Open the shift",
          text: say(typed(id), "open", rewriteShift(), when),
        },
      ]);
    if (clock)
      return ask("This adds whole days off. For hours, use Time off.", [
        { label: "Whole days", text: say(typed(id), "off", when) },
      ]);
    if (!days) {
      // Whole days off follow the calendar. Each shift touches one or two
      // dates, and the last shift can extend beyond this schedule.
      const worked = new Set<string>();
      for (const row of book.roster.byPerson.get(id) ?? []) {
        const start = row.actual_start_datetime.slice(0, 10);
        const end = row.actual_end_datetime.slice(0, 10);
        if (start <= book.last) worked.add(start);
        if (end !== start && end <= book.last && !shiftBeforeDate(row, end))
          worked.add(end);
      }
      const all = [...worked].sort();
      const upcoming = all.filter((date) => date >= book.today);
      return ask(
        `Add the days, for example ${exampleDay}.`,
        shown(upcoming.length ? upcoming : all).map((date) => ({
          label: dayText(date),
          text: say(
            typed(id),
            "off",
            typedDays({ first: date, last: date }, book),
          ),
        })),
      );
    }
    return outside() ?? act({ kind: "off", id, ...days });
  }
  /** The typed shift words again. */
  const rewriteShift = () =>
    meaning.shiftAt.map((i) => tokens[i]!.raw).join(" ");

  function sick(): Reading {
    const [id] = known;
    if (names.length > 1)
      return ask(
        "One person at a time. Who called off?",
        known.map((one) => ({
          label: label(one),
          text: say(typed(one), "sick", rewriteShift(), when),
        })),
      );
    const away = outside();
    if (away) return away;
    const theirs = rows.filter(
      (row) =>
        !isOpen(row) && (id === undefined || holds(id)(row)) && fitsShift(row),
    );
    const found = days
      ? theirs.filter(
          (row) =>
            days.first <= row.schedule_date && row.schedule_date <= days.last,
        )
      : [];
    if (id === undefined) {
      if (!days) {
        if (!hasShift)
          return ask(
            "Who called off?",
            whoChoices([], say("sick", rewriteShift())),
          );
        return theirs.length > 0
          ? askShift("Which shift?", coming(theirs), (row) => ({
              label: `${shiftPlace(row)}, ${boardShiftClock(row)}, ${label(row.assigned_employee_id!)}`,
              text: say(
                typed(row.assigned_employee_id!),
                "sick",
                shiftWords(row),
                dayOf(row),
              ),
            }))
          : ask(`Nobody works ${shiftText} in this schedule.`);
      }
      const [only] = found;
      if (only && hasShift && found.length === 1)
        return act(
          { kind: "sick", id: only.assigned_employee_id!, row: only },
          {
            who: label(only.assigned_employee_id!),
            people: [only.assigned_employee_id!],
          },
        );
      const there = holders(during(days).filter(fitsShift));
      return ask(
        hasShift && there.length === 0
          ? `Nobody works ${shiftText} on ${rangeText(days.first, days.last)}.`
          : "Who called off?",
        whoChoices(there, say("sick", rewriteShift(), when)),
      );
    }
    const offer = (row: Assignment) => ({
      label: `${shiftPlace(row)}, ${boardShiftClock(row)}`,
      text: say(typed(id), "sick", shiftWords(row), dayOf(row)),
    });
    if (!days)
      return theirs.length > 0
        ? askShift("Which shift?", coming(theirs), offer)
        : ask(`${label(id)} has no ${shiftText || "shift"} in this schedule.`);
    const [row] = found;
    if (!row)
      return ask(
        `${label(id)} has no ${shiftText || "shift"} on ${rangeText(days.first, days.last)}.`,
        book.person(id).active && !readOnly
          ? [{ label: "Add time off", text: say(typed(id), "off", when) }]
          : [],
      );
    return found.length === 1
      ? act({ kind: "sick", id, row })
      : askShift("One shift at a time. Which one?", found, offer);
  }

  function openUp(): Reading {
    const [id] = known;
    if (names.length > 1)
      return ask(
        "One person at a time. Whose shift?",
        known.map((one) => ({
          label: label(one),
          text: say(typed(one), "open", rewriteShift(), when),
        })),
      );
    const away = outside();
    if (away) return away;
    const offer = (row: Assignment) => ({
      label: `${shiftPlace(row)}, ${boardShiftClock(row)}${id === undefined ? `, ${label(row.assigned_employee_id!)}` : ""}`,
      text: say(
        typed(row.assigned_employee_id!),
        "open",
        shiftWords(row),
        dayOf(row),
      ),
    });
    const taken = rows.filter(
      (row) =>
        !isOpen(row) && (id === undefined || holds(id)(row)) && fitsShift(row),
    );
    if (!days) {
      if (id === undefined && !hasShift)
        return ask(
          `Add a name or a shift, and the day, for example ${exampleDay}.`,
          whoChoices([], "open"),
        );
      return taken.length > 0
        ? askShift("Which shift?", coming(taken), offer)
        : ask(
            id === undefined
              ? `Nobody works ${shiftText} in this schedule.`
              : `${label(id)} has no ${shiftText || "shift"} in this schedule.`,
          );
    }
    const found = taken.filter(
      (row) =>
        days.first <= row.schedule_date && row.schedule_date <= days.last,
    );
    const on = rangeText(days.first, days.last);
    if (found.length === 0) {
      if (id !== undefined)
        return ask(`${label(id)} has no ${shiftText || "shift"} on ${on}.`);
      return ask(
        during(days).some((row) => isOpen(row) && fitsShift(row))
          ? `${shiftText || "Every shift"} on ${on} is already open.`
          : `There is no ${shiftText || "shift"} on ${on}.`,
      );
    }
    if (id === undefined && !hasShift)
      return askShift("Which shift?", found, offer);
    // Two shifts on one day are only opened together when that was said.
    const perDay = new Map<string, number>();
    for (const { schedule_date } of found)
      perDay.set(schedule_date, (perDay.get(schedule_date) ?? 0) + 1);
    if (!meaning.all && [...perDay.values()].some((count) => count > 1))
      return askShift(
        id === undefined ? "Whose shift?" : "Which shift?",
        found,
        offer,
        {
          label: found.length === 2 ? "Both" : `All ${found.length}`,
          text: say(
            id === undefined ? "" : typed(id),
            "open all",
            rewriteShift(),
            when,
          ),
        },
      );
    const locked = found.filter((row) => row.locked);
    const free = found.filter((row) => !row.locked);
    if (free.length === 0) return ask(lockedText(locked));
    const people = [...new Set(holders(free))];
    return act(
      { kind: "open", rows: free, locked },
      {
        who: andList(people.map(label)),
        what:
          free.length === 1
            ? `Mark ${codeAndClock(free[0]!)} open`
            : `Mark ${free.length} shifts open`,
        people,
      },
    );
  }
  const lockedText = (shifts: readonly Assignment[]) =>
    `${shiftList(shifts)} ${shifts.length === 1 ? "is locked. Unlock it" : "are locked. Unlock them"} first.`;

  function swap(): Reading {
    const [one, two] = known;
    if (one === undefined)
      return ask(
        `Add two names and the day, for example ${exampleDay}.`,
        whoChoices([], say("swap", rewriteShift(), when)),
      );
    if (known.length > 2) return ask("Two people can swap. Take a name out.");
    const away = outside();
    if (away) return away;
    const worked = (id: string) => {
      const shifts = book.roster.byPerson.get(id) ?? [];
      return days ? assignmentsInRange(shifts, days.first, days.last) : shifts;
    };
    const mine = worked(one);
    // Keep each position and time beside the name it qualified.
    const swapDay = (row: Assignment) =>
      rewrite(tokens, meaning.dateAt, dayOf(row));
    if (two === undefined) {
      if (mine.length === 0)
        return ask(
          `${label(one)} has no shift${days ? ` on ${rangeText(days.first, days.last)}` : " in this schedule"}.`,
        );
      const unlockedMine = mine.filter((row) => !row.locked);
      if (unlockedMine.length === 0) return ask(lockedText(mine));
      if (!isOneDay)
        return ask(
          "Which day?",
          distinct(coming(unlockedMine), (row) => row.schedule_date).map(
            (row) => ({
              label: dayText(row.schedule_date),
              text: swapDay(row),
            }),
          ),
        );
      const there = during(days).filter(
        (row) => !isOpen(row) && !row.locked && !holds(one)(row),
      );
      if (there.length === 0)
        return ask(
          `Nobody else has an unlocked shift on ${base.when} to swap with ${label(one)}.`,
        );
      return ask(
        `Who swaps with ${label(one)}?`,
        [...new Set(holders(there))].map((other) => ({
          label: label(other),
          text: rewrite(tokens, [], `with ${typed(other)}`),
        })),
      );
    }
    if (one === two) return ask("Add a second person to swap with.");
    const other = worked(two);
    if (!isOneDay) {
      // Look for upcoming shifts only among the days they share. Otherwise
      // reversing the two names could hide every matching day.
      const dateOf = (row: Assignment) => row.schedule_date;
      const otherDates = new Set(other.map(dateOf));
      const shared = mine.filter((row) => otherDates.has(dateOf(row)));
      const upcoming = (row: Assignment) => !shiftBeforeDate(row, book.today);
      const later = new Set(other.filter(upcoming).map(dateOf));
      const next = shared.filter(
        (row) => later.has(dateOf(row)) && upcoming(row),
      );
      const both = distinct(next.length ? next : shared, dateOf);
      return both.length > 0
        ? ask(
            "Swap on which day?",
            both.map((row) => ({
              label: dayText(row.schedule_date),
              text: swapDay(row),
            })),
          )
        : ask(
            `${label(one)} and ${label(two)} have no day in common${days ? " then" : " in this schedule"}.`,
          );
    }
    const pair = [one, two];
    const theirs = [mine, other];
    // A shift immediately following a name may include a full range even
    // when the board could identify it by code alone.
    const after = names.map(({ at }) => {
      const first = at.at(-1)! + 1;
      let end = first;
      while (meaning.shiftAt.includes(end)) end++;
      const follows = ({ at }: { at: readonly number[] }) =>
        at[0]! >= first && at[0]! < end;
      return {
        size: end - first,
        calls: meaning.calls.filter(follows),
        times: clocks.filter(follows),
      };
    });
    const picked = after.map(({ size, calls, times }, n) =>
      size === 0 || times.length > 1
        ? []
        : theirs[n]!.filter(
            (row) =>
              calls.every(({ name }) => fitsCall(row, name)) &&
              times.every((time) => fitsClock(row, time)),
          ),
    );
    // A shift can also come before a name or beside the recipient. Use it
    // for either person only when the words aren't a pair of named shifts.
    const isPlaced =
      after[0]!.size + after[1]!.size === meaning.shiftAt.length &&
      after.every(({ size }, n) => size === 0 || picked[n]!.length > 0);
    // Each swap choice can need its own range to identify the shift. Never
    // pool two clocks across people when a name and shift do not match.
    if (clocks.length > 1 && !isPlaced) return chooseClock();
    // In "AM 0645", the clock and position must belong to one shift.
    // A separate position by the other person's name can name their shift.
    const timedCall =
      clock &&
      (meaning.calls.find(({ at }) => at.at(-1)! + 1 === clock.at[0]) ??
        meaning.calls.find(({ at }) => at[0] === clock.at.at(-1)! + 1));
    const qualifiers = meaning.calls
      .filter((call) => call !== timedCall)
      .map(
        ({ name }) =>
          (row: Assignment) =>
            fitsCall(row, name),
      );
    if (clock)
      qualifiers.push(
        (row) =>
          fitsClock(row) && (!timedCall || fitsCall(row, timedCall.name)),
      );
    const missingShift = () =>
      ask(
        `Neither ${label(one)} nor ${label(two)} has ${shiftText} on ${base.when}.`,
      );
    if (
      !isPlaced &&
      qualifiers.some((fits) => !theirs.some((all) => all.some(fits)))
    )
      return missingShift();
    const left = theirs.map((all, n) => {
      const named = isPlaced
        ? picked[n]!
        : all.filter((row) => qualifiers.some((fits) => fits(row)));
      return named.length > 0 ? named : all;
    });
    /** Says again which of several shifts it is, once that is clear. */
    const settled = (n: number) =>
      theirs[n]!.length > 1 && left[n]!.length === 1
        ? shiftWords(left[n]![0]!)
        : "";
    const chosen: Assignment[] = [];
    for (const [n, id] of pair.entries()) {
      const [row] = left[n]!;
      if (!row) return ask(`${label(id)} has no shift on ${base.when}.`);
      if (left[n]!.length > 1)
        return askShift(`Which shift of ${label(id)}?`, left[n]!, (shift) => ({
          label: codeAndClock(shift),
          text: say(
            "swap",
            ...pair.flatMap((other, m) => [
              typed(other),
              m === n ? shiftWords(shift) : settled(m),
            ]),
            when,
          ),
        }));
      chosen.push(row);
    }
    if (!isPlaced && qualifiers.some((fits) => !chosen.some(fits)))
      return missingShift();
    const locked = chosen.filter((row) => row.locked);
    if (locked.length > 0) return ask(lockedText(locked));
    const [first, second] = chosen;
    if (sameWork(first!, second!))
      return ask(
        `Both work ${codeAndClock(first!)} that day. A swap changes nothing.`,
      );
    return act({ kind: "swap", first: first!, second: second! });
  }

  /** One person, or nobody yet, for one shift on one day. */
  function assign(id: string | null, source: string | null): Reading {
    const who = id === null ? "" : typed(id);
    const inactive = id === null ? null : notActive(id);
    if (inactive) return inactive;
    const from = source === null ? "" : `from ${typed(source)}`;
    const offerDays = (shifts: readonly Assignment[]) => {
      const free = shifts.filter(isOpen);
      return distinct(
        coming(free.length > 0 && source === null ? free : shifts),
        (row) => row.schedule_date,
      ).map((row) => ({
        label: `${dayText(row.schedule_date)}${isOpen(row) ? ", open" : ""}`,
        text: say(who, rewriteShift(), dayOf(row), from),
      }));
    };
    const alsoNameChoices = (): Choice[] => {
      if (id !== null || meaning.alsoNames.length === 0) return [];
      return meaning.alsoNames.flatMap((personId) => {
        const words = new Set(book.person(personId).words);
        const replaceAt = meaning.shiftAt.filter((idx) =>
          words.has(tokens[idx]!.key),
        );
        if (replaceAt.length === 0) return [];
        return [
          {
            label: `${label(personId)} (person)`,
            text: rewrite(tokens, replaceAt, typed(personId)),
          },
        ];
      });
    };
    if (!days) {
      const all = rows.filter(fitsShift);
      const mine = source === null ? all : all.filter(holds(source));
      if (all.length > 0)
        return ask(`Add the day, for example ${exampleDay}.`, offerDays(mine));
      const personChoices = alsoNameChoices();
      return ask(
        personChoices.length > 0
          ? `There is no ${shiftText} in this schedule. Did you mean:`
          : `There is no ${shiftText} in this schedule.`,
        personChoices,
      );
    }
    const away = outside();
    if (away) return away;
    const inDays = during(days);
    const there = inDays.filter(fitsShift);
    if (there.length === 0) {
      const personChoices = alsoNameChoices();
      const free = inDays.filter((row) => isOpen(row) && !row.locked);
      if (personChoices.length > 0 && !free.length)
        return ask(
          `There is no ${shiftText} on ${base.when}. Did you mean:`,
          personChoices,
        );
      if (!free.length) return ask(`There is no ${shiftText} on ${base.when}.`);
      const openPrompt = askShift(
        `There is no ${shiftText} on ${base.when}.`,
        free,
        (row) => ({
          label: `${shiftPlace(row)}, ${boardShiftClock(row)}, open`,
          text: say(who, shiftWords(row), dayOf(row)),
        }),
      );
      return personChoices.length > 0
        ? ask(openPrompt.message, [...personChoices, ...openPrompt.choices])
        : openPrompt;
    }
    if (!isOneDay)
      return ask("One shift at a time. Which day?", offerDays(there));
    const matching = source === null ? there : there.filter(holds(source));
    if (matching.length === 0)
      return ask(`${label(source!)} has no ${shiftText} on ${base.when}.`);
    // An opening takes precedence among seats for one position. A shared
    // code must still let the manager choose which position they mean.
    const multiplePositions =
      calls.some((name) => book.codes.has(name)) &&
      matching.some(
        (row) => row.shift_position_id !== matching[0]!.shift_position_id,
      );
    const held = id === null ? [] : there.filter(holds(id));
    const available = held.length
      ? matching.filter(
          (row) => !held.some((mine) => samePositionAndTime(mine, row)),
        )
      : matching;
    if (id !== null && !available.length)
      return ask(`${label(id)} already has ${shiftText} that day.`);
    const open =
      source === null && !multiplePositions ? available.filter(isOpen) : [];
    const left = open.length ? open : available;
    const free = left.filter((row) => !row.locked);
    if (free.length === 0) return ask(lockedText(left.slice(0, 1)));
    const targets = distinct(free, (row) =>
      isOpen(row) ? openLine(row) : row.id,
    );
    if (
      targets.length > 1 ||
      multiplePositions ||
      available.length < matching.length
    ) {
      const same =
        targets.length > 1 &&
        targets.every((row) => !isOpen(row) && sameWork(row, targets[0]!));
      return askShift(
        same ? `Whose ${shiftText}?` : "Which shift?",
        targets,
        (row) => {
          const holder = row.assigned_employee_id;
          return {
            label: !holder
              ? codeAndClock(row)
              : same
                ? label(holder)
                : `${codeAndClock(row)}, ${label(holder)}`,
            text: say(
              who,
              shiftWords(row),
              when,
              holder ? `from ${typed(holder)}` : "",
            ),
          };
        },
      );
    }
    const row = targets[0]!;
    const holder = isOpen(row) ? null : row.assigned_employee_id;
    if (id === null) {
      // Keep a supplied template or other qualifier when adding the name.
      const text = say(rewriteShift(), when, from);
      return ask(
        holder === null
          ? `Who works ${shiftPlace(row)}?`
          : `${label(holder)} has ${shiftPlace(row)}. Who takes it?`,
        whoChoices([], text),
        {
          rank: { row, text },
          what: codeAndClock(row),
        },
      );
    }
    return act(
      { kind: "assign", id, row, from: holder },
      {
        who: holder ? `${label(id)} ← ${label(holder)}` : label(id),
        what: codeAndClock(row),
      },
    );
  }

  function noVerb(): Reading {
    const uniqueKnown = [...new Set(known)];
    if (names.length > 1 && uniqueKnown.length === 1) {
      const onlyId = uniqueKnown[0]!;
      return ask(`${label(onlyId)} is named more than once.`, [
        {
          label: `Use ${label(onlyId)} once`,
          text: say(typed(onlyId), rewriteShift(), when),
        },
      ]);
    }
    const from = names.filter(({ role }) => role === "from");
    const to = names.filter(({ role }) => role === "to");
    if (names.length === 2 && hasShift) {
      if (from.length === 1) {
        const source = from[0]!.ids[0]!;
        const target = uniqueKnown.find((id) => id !== source);
        if (target !== undefined) return assign(target, source);
      }
      if (to.length === 1) {
        const target = to[0]!.ids[0]!;
        const source = uniqueKnown.find((id) => id !== target);
        if (source !== undefined) return assign(target, source);
      }
    }
    if (names.length > 1) {
      const [one, two] = uniqueKnown;
      if (uniqueKnown.length > 2)
        return ask(
          "One person at a time. Who is it about?",
          uniqueKnown.map((id) => {
            const role = names.find((group) => group.ids[0] === id)?.role;
            return {
              label: label(id),
              text: say(
                role === "from" ? "from" : "",
                typed(id),
                rewriteShift(),
                when,
              ),
            };
          }),
        );
      return ask(`${label(one!)} and ${label(two!)}: what should happen?`, [
        {
          label: "Swap their shifts",
          text: say("swap", rewrite(tokens, [], "")),
        },
        ...(hasShift
          ? [
              [one!, two!],
              [two!, one!],
            ].map(([id, other]) => ({
              label: `${label(id!)} takes ${shiftText}`,
              text: say(
                typed(id!),
                rewriteShift(),
                when,
                `from ${typed(other!)}`,
              ),
            }))
          : uniqueKnown.map((id) => ({
              label: `Only ${label(id)}`,
              text: say(typed(id), when),
            }))),
      ]);
    }
    const [id] = known;
    if (hasShift) {
      // "Hana's T4 on Jan 9" still needs the person who gets it.
      const isSource = from.length === 1;
      return assign(isSource ? null : (id ?? null), isSource ? id! : null);
    }
    if (id === undefined)
      return days
        ? (outside() ?? act({ kind: "go", date: laterOf(days.first) }))
        : ask("Try a name, a shift and a day.", [], { isOther: true });
    if (!days) return act({ kind: "person", id });
    const away = outside();
    if (away) return away;
    const inDays = during(days);
    const person = book.person(id);
    const mine = holds(id);
    const { choices, notice } = shiftChoices(
      inDays.filter(
        (row) => mine(row) || (person.active && isOpen(row) && !row.locked),
      ),
      book,
    );
    const theirsAll = choices.filter(mine);
    const theirsOpenable = theirsAll.filter((row) => !row.locked);
    if (!person.active && theirsAll.length === 0)
      return ask(
        `${person.label} is not on the active staff list and has no shifts on ${base.when}.`,
      );
    const limit = MOST_CHOICES - Number(person.active);
    const openAll = choices.filter(isOpen);
    const formatShift = (row: Assignment) => ({
      label: `${shiftPlace(row)}, ${boardShiftClock(row)}`,
      words: say(shiftWords(row), dayOf(row)),
    });
    // Reserve budget for "Called off" so open shifts never crowd it out.
    const reservedSick = Math.min(
      theirsAll.length,
      openAll.length > 0 ? 2 : limit,
    );
    const openableCap = Math.max(0, limit - reservedSick);
    const openableCount = Math.min(theirsOpenable.length, openableCap);
    const openSlots = Math.max(0, limit - openableCount - reservedSick);
    const openPicked = openAll.slice(0, openSlots);
    const sickCap = Math.max(0, limit - openableCount - openPicked.length);
    const theirs = theirsOpenable.slice(0, openableCount).map(formatShift);
    const sickChoices = theirsAll.slice(0, sickCap).map(formatShift);
    return ask(
      say(`What changes for ${person.label} on ${base.when}?`, notice),
      [
        ...(person.active
          ? [{ label: "Time off", text: say(typed(id), "off", when) }]
          : []),
        ...theirs.map(({ label, words }) => ({
          label: `Mark ${label} open`,
          text: say(typed(id), "open", words),
        })),
        ...sickChoices.map(({ label, words }) => ({
          label: `Called off ${label}`,
          text: say(typed(id), "sick", words),
        })),
        ...openPicked.map((row) => ({
          label: `Work ${shiftPlace(row)}, ${boardShiftClock(row)}`,
          text: say(typed(id), shiftWords(row), dayOf(row)),
        })),
      ],
    );
  }
  const needsDay = (month: string) =>
    `Write the day after “${month}”, for example “${month} 3”.`;
  const laterOf = (date: string) => (date < book.first ? book.first : date);
  const isChange =
    verbs.some((one) => one !== "sick" || !readOnly?.callOff) ||
    hasShift ||
    names.length > 1 ||
    (names.length === 1 && days !== null);
  /** Shows what it is about, and says why it stays as it is. */
  function onlyLook(reason: string): Reading {
    const [id] = known;
    const what = { message: reason };
    if (days)
      return outside() ?? act({ kind: "go", date: laterOf(days.first) }, what);
    return id === undefined ? ask(reason) : act({ kind: "person", id }, what);
  }

  const clockHint = "Use one start time or a range like 0700–1500.";
  function chooseClock(): Reading {
    return ask(
      `${clockHint} Which shift did you mean?`,
      clocks.map((choice) => ({
        label: choice.at.map((i) => tokens[i]!.raw).join(" "),
        text: rewrite(
          tokens,
          clocks.flatMap((other) => (other === choice ? [] : other.at)),
          "",
        ),
      })),
      { what: null },
    );
  }

  function read(): Reading {
    if (
      clocks.length > 1 &&
      !(verb === "swap" && verbs.length === 1 && clocks.length === 2)
    )
      return chooseClock();
    const unclear = names.find(({ ids }) => ids.length > 1);
    if (unclear) {
      const { at, ids } = unclear;
      const words = at.map((i) => tokens[i]!.raw).join(" ");
      return ask(
        `${countWord(ids.length)} people match “${words}”. ${ids.length > MOST_CHOICES ? "Type more of the name." : "Which one?"}`,
        ids.map((id) => ({
          label: label(id),
          text: fullName(at, typed(id)),
        })),
        { people: [...known, ...ids] },
      );
    }
    if (meaning.monthAt !== null)
      return ask(needsDay(tokens[meaning.monthAt]!.raw));
    if (dates.kind === "problem") return ask(dates.message);
    if (dates.kind === "ask")
      return ask(
        dates.question,
        dates.choices.map((choice) => ({
          label: rangeText(choice.first, choice.last),
          text: rewrite(tokens, dates.at, typedDays(choice, book)),
        })),
      );
    if (readOnly && isChange && !(verb === "sick" && readOnly.callOff))
      return onlyLook(readOnly.text);
    if (verbs.length > 1)
      return ask(
        "That asks for two things. Which one?",
        verbs.map((one) => ({
          label: verbLabel[one],
          text: rewrite(
            tokens,
            meaning.verbs.flatMap(({ verb: other, at }) =>
              other === one ? [] : at,
            ),
            "",
          ),
        })),
        { what: null },
      );
    if (!verb) return noVerb();
    switch (verb) {
      case "off":
        return timeOff();
      case "sick":
        return sick();
      case "open":
        return openUp();
      case "swap":
        return swap();
    }
  }

  const isAnything =
    names.length > 0 ||
    verbs.length > 0 ||
    hasShift ||
    dates.kind !== "none" ||
    meaning.monthAt !== null;
  if (meaning.incompleteClock) return ask(clockHint, [], { what: null });
  const { unknown } = meaning;
  if (unknown.length > 0) {
    const words = unknown.map(({ raw }) => `“${raw}”`);
    const isOne = words.length === 1;
    const suggestions = unknown.flatMap((entry) =>
      entry.near.map((near) => ({
        label: isOne ? near.label : `${near.label} (for “${entry.raw}”)`,
        text: book.people.some((person) => person.typed === near.typed)
          ? fullName([entry.at], near.typed)
          : rewrite(tokens, [entry.at], near.typed),
      })),
    );
    return ask(
      `${andList(words)} ${isOne ? "is not a name, shift or day" : "are not names, shifts or days"} here.${suggestions.length > 0 ? " Did you mean:" : ""}`,
      suggestions,
      { isOther: !isAnything, isUnknown: true },
    );
  }
  const reading = read();
  return meaning.unfinished
    ? {
        ...reading,
        action: null,
        message: isAnything ? "Keep typing." : reading.message,
        choices: [],
        rank: null,
      }
    : reading;
}
