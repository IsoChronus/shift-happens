import { useId, useMemo, useState, type SubmitEvent } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useDialogDraft } from "../hooks/useWindowDraft";
import {
  DirtySwitchDialog,
  LoadError,
  RecordFeedback,
} from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { ModalDialog } from "../components/ModalDialog";
import { timings } from "../coverage/timings";
import {
  assignmentsInRange,
  positionCode,
  positionLabel,
  positionName,
  positionTitle,
  type AssignmentIndex,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import type { Employee } from "../lib/employees";
import {
  addLocalDays,
  displayLocalDate,
  formatLocalDate,
  localToday,
  localWeekday,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import { parseFlexibleTime } from "../lib/localTime";
import { timeOfDayClass } from "../lib/timeOfDay";
import { MAX_SCHEDULE_DAYS } from "../lib/periods";
import {
  isOvernightShift,
  listPositions,
  type Position,
} from "../lib/positionsCoverage";
import type { Feedback } from "../lib/recordFeedback";
import { isActive } from "../lib/records";
import type { AddShiftRequest } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import { shiftNameHasClock } from "../lib/shiftTime";
import {
  listShiftTemplates,
  positionColumnLabels,
  restrictionTargetLabels,
  type ShiftTemplate,
} from "../lib/shiftTemplates";
import { capitalize, textSearchKey } from "../lib/text";
import {
  isDateYear,
  nextWeekday,
  RELATIVE_WORDS,
  WEEKDAY_WORDS,
} from "../typeIt/dates";
import { MONTH_WORDS, monthAndDay } from "../typeIt/words";

type Request = Omit<AddShiftRequest, "acknowledged_warning_ids">;

/** Recognize attempts at a clock time, including malformed minutes. Only
 * parseFlexibleTime decides whether the time is valid. A bare 17 is a date. */
const clockToken = /^(?::\d|\d+:|\d{3,}|\d+[ap]m?$)/;
const offsetToken = /^[+-]\d+d$/;
const numbered = (word: string) => /^#\d+$/.test(word);
// A separate P can be a position code. Only join a standalone AM or PM.
const clockRange =
  /(?<!\S)\d[\d:]*(?:[ap]m?|\s+[ap]m)?\s*-(?:\s*\d[\d:]*(?:[ap]m?|\s+[ap]m)?)?(?!\S)/g;
/** A word that a following "am" or "pm" makes a clock time: "7" or "7:30". */
const clockHour = /^\d{1,4}(:\d{2})?$/;
/** The "am" or "pm" typed apart from its hour. */
const meridiem = /^[ap]m$/;
/** A day of the month: "5", "05" or "5th". */
const dayWord = /^(0?[1-9]|[12]\d|3[01])(st|nd|rd|th)?$/;
/** Keep even an unfinished year attached. "1/5/027" must never become a
 * day number and a clock. */
const slashDate = /^\d{1,2}\/\d{1,2}(?:\/.*)?$/;
const isoDate = /^\d{4}-\d{2}-\d{2}$/;

/** Keep a missing or invalid endpoint so a range cannot silently turn into
 * just a start time. */
function clockParts(word: string) {
  if (isoDate.test(word) || word.includes("/")) return [];
  const parts = word.split("-");
  return parts.some((part) => clockToken.test(part)) ||
    (parts.length > 1 && parts.some((part) => /^\d{1,2}$/.test(part)))
    ? parts
    : [];
}

/** Words with their own meaning, never taken as part of somebody's name. */
const reservedWords = new Set([
  ...WEEKDAY_WORDS.keys(),
  ...RELATIVE_WORDS.keys(),
  "open",
  "unassigned",
  "day",
  "evening",
  "night",
]);
/** Words that can stand in quick-add text without naming anybody. */
const smallWords = new Set([
  ...reservedWords,
  ..."eve this next".split(" "),
  ..."shift extra add new please".split(" "),
  ..."a an and at by for from in of on the to with".split(" "),
]);

/** "5-Jan" as "1/5" and "5-Jan-27" as "1/5/27". Any other word with a month
 * between dashes comes apart at them, and the rest stay whole. */
function splitMonthDashes(word: string): readonly string[] {
  const parts = word.split("-");
  const month = parts.find((part) => MONTH_WORDS.has(part));
  if (month === undefined) return [word];
  const rest = parts.filter((part) => part !== month);
  const date = [MONTH_WORDS.get(month), ...rest].join("/");
  return slashDate.test(date) ? [date] : parts;
}

/** The words of quick-add text or of a name, spelled one way: "O'Neil-Ray" is
 * "oneil" and "ray", and "Jan5" is "jan" and "5". A time range such as
 * "0900–1730" and a date such as "1/5" stay one word. Keep symbols and
 * footnote marks attached to position codes so B, B+, B* and B† differ. */
const words = (text: string) =>
  textSearchKey(text)
    .replace(/['’]/g, "")
    .replace(/[–—]/g, "-")
    .replace(/[,;]/g, " ")
    .replace(/(\d\s*)([ap])\.\s*m\.?(?=\s|$|-)/g, "$1$2m")
    .replace(clockRange, (range) => range.replace(/\s+/g, ""))
    // Strip surrounding punctuation before deciding whether a slash is
    // part of a date. Splitting "(1/1)" would leave just the day 1.
    .split(/[^\p{L}\p{M}\p{N}\p{S}#*†‡:/-]+|(?<=\p{L})-(?=\p{L})/u)
    .flatMap((part) => {
      const date = part.replace(/:$/, "");
      return slashDate.test(date) || isoDate.test(date)
        ? [date]
        : part.split("/");
    })
    .flatMap((word) => monthAndDay(word) ?? splitMonthDashes(word))
    .filter((word) => /[\p{L}\p{N}\p{S}#*†‡]/u.test(word));

type NamesOf<T> = (record: T) => readonly string[];
const staffNames: NamesOf<Employee> = (e) => [
  e.display_name,
  `${e.first_name} ${e.last_name}`,
];
const positionNames = (p: Position & { aliases?: ReadonlySet<string> }) => [
  ...(p.aliases ?? new Set([p.name, positionName(p), positionLabel(p)])),
];
const shiftNames: NamesOf<{ name: string }> = (t) => [t.name];

const splitNames = new WeakMap<object, readonly (readonly string[])[]>();
/** The words of every name of a record. They are kept, as each typed key reads
 * all staff several times. */
function nameWords<T extends object>(record: T, namesOf: NamesOf<T>) {
  let names = splitNames.get(record);
  if (!names) {
    names = namesOf(record).map(words);
    splitNames.set(record, names);
  }
  return names;
}

/** A record the text names, and the words that are left without its name. */
interface Match<T> {
  readonly record: T;
  readonly rest: readonly string[];
}

/** Every record with a name that stands in the text word for word. */
function fullNames<T extends object>(
  text: readonly string[],
  records: readonly T[],
  namesOf: NamesOf<T>,
) {
  return records.flatMap((record) =>
    nameWords(record, namesOf).flatMap((parts) => {
      const at = text.findIndex((_, start) =>
        parts.every((part, i) => part === text[start + i]),
      );
      return parts.length > 0 && at >= 0
        ? [{ record, at, size: parts.length }]
        : [];
    }),
  );
}

/** The record with the longest full name in the text, so "T12" is not T1.
 * Several when they share that name or the text has two such names. */
function namedInFull<T extends object>(
  text: readonly string[],
  records: readonly T[],
  namesOf: NamesOf<T>,
): readonly Match<T>[] {
  const found = fullNames(text, records, namesOf);
  const size = Math.max(...found.map((match) => match.size));
  const longest = found.filter((match) => match.size === size);
  return longest
    .filter(
      ({ record }, i) => longest.findIndex((m) => m.record === record) === i,
    )
    .map(({ record, at }) => ({
      record,
      rest: text.filter((_, i) => i < at || i >= at + size),
    }));
}

/** The record with the most words of its name in the text. Several when that
 * is a tie, such as a first name two people share. */
function namedInPart<T extends object>(
  text: readonly string[],
  records: readonly T[],
  namesOf: NamesOf<T>,
): readonly Match<T>[] {
  // Full names that tie stay a tie: their parts can't tell them apart.
  if (fullNames(text, records, namesOf).length > 0) return [];
  const found = records.map((record) => ({
    record,
    said: [...new Set(nameWords(record, namesOf).flat())].filter(
      (word) =>
        word.length >= 3 &&
        !reservedWords.has(word) &&
        text.includes(word) &&
        !offsetToken.test(word),
    ),
  }));
  const most = Math.max(...found.map(({ said }) => said.length));
  if (most === 0) return [];
  return found
    .filter(({ said }) => said.length === most)
    .map(({ record, said }) => ({
      record,
      rest: text.filter((word) => !said.includes(word)),
    }));
}

/** Join clock times and dates before a position such as "PM" can take the
 * second half of "7 PM". A date such as "Jan 5" or "5 Jan" becomes one word,
 * "jan/5", so that none of it is taken for a name, a time or another day. "Jan
 * 5, 2027" and "5th of Jan" can't mean a person called Jan, so they lose the
 * name as well: "1/5/2027" and "1/5". `isName` tells the 4 of "Unit 4" from a
 * day. */
function joinDatesAndTimes(
  text: readonly string[],
  isName: (at: number) => boolean,
  isYear: (word: string) => boolean,
) {
  const word = (at: number) => text[at] ?? "";
  const isMonth = (at: number) => MONTH_WORDS.has(word(at)) && !isName(at);
  const isDay = (at: number) => dayWord.test(word(at)) && !isName(at);
  const joined: string[] = [];
  const statedMonths: number[] = [];
  for (let i = 0; i < text.length; i++) {
    // Like "Jan 5 2027", "1/5 2027" supplies the year separately.
    if (
      /^\d{1,2}\/\d{1,2}$/.test(word(i)) &&
      !isName(i) &&
      !isName(i + 1) &&
      isYear(word(i + 1))
    ) {
      joined.push(`${word(i)}/${word(i + 1)}`);
      i++;
      continue;
    }
    const before = word(i - 1);
    const monthFirst = isMonth(i) && isDay(i + 1);
    // In "5 Jan 9" the month belongs to the 9, but in "5 Jan 9 am" to the 5.
    const dayFirst =
      isDay(i) &&
      isMonth(i + 1) &&
      (!isDay(i + 2) || meridiem.test(word(i + 3)));
    const dayOf = isDay(i) && word(i + 1) === "of" && isMonth(i + 2);
    if (!monthFirst && !dayFirst && !dayOf) {
      // In "on May" or "on May Fri 5", May still belongs to the date.
      const month =
        before === "on" && !isName(i) ? MONTH_WORDS.get(word(i)) : undefined;
      if (month !== undefined) statedMonths.push(month);
      else if (
        clockHour.test(word(i)) &&
        meridiem.test(word(i + 1)) &&
        !isName(i) &&
        !isName(i + 1)
      ) {
        joined.push(word(i) + word(i + 1));
        i++;
      } else joined.push(word(i));
      continue;
    }
    const end = dayOf ? i + 2 : i + 1;
    const month = word(monthFirst ? i : end);
    const date = [month, parseInt(word(monthFirst ? end : i), 10)];
    i = end;
    if (isYear(word(i + 1)) && !isName(i + 1)) date.push(word(++i));
    // Keep "on May 5" and "Fri May 5" together even if May is on staff.
    if (
      dayOf ||
      date.length > 2 ||
      before === "on" ||
      WEEKDAY_WORDS.has(before)
    )
      date[0] = MONTH_WORDS.get(month) ?? month;
    joined.push(date.join("/"));
  }
  return { joined, statedMonths };
}

/** The parts of a joined date, or of one typed as "1/5/27". */
function dateParts(date: string) {
  const parts = /^([^/]+)\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(date);
  if (!parts) return null;
  const [, month = "", day, year] = parts;
  if (year === "0000") return null;
  return {
    month: MONTH_WORDS.get(month) ?? Number(month),
    day: Number(day),
    year: year === undefined ? undefined : Number(year.padStart(4, "20")),
  };
}

/** A weekday alone means its first occurrence. A numbered day has to
 * identify a single date, even in a draft with two January 1s. */
function matchingDates(
  schedule: Schedule,
  weekday: number | undefined,
  day: number | undefined,
  month: number | undefined,
  year: number | undefined,
) {
  const matches: string[] = [];
  const start = parseLocalDate(schedule.start_date);
  if (!start.ok || (weekday === undefined && day === undefined)) return matches;
  for (let offset = 0; offset < MAX_SCHEDULE_DAYS; offset++) {
    const date = addLocalDays(start.value, offset);
    if (!date.ok) break;
    const iso = formatLocalDate(date.value);
    if (iso > schedule.end_date) break;
    if (
      (day === undefined || date.value.day === day) &&
      (month === undefined || date.value.month === month) &&
      (year === undefined || date.value.year === year) &&
      (weekday === undefined || localWeekday(date.value) === weekday)
    ) {
      matches.push(iso);
      if (day === undefined) break;
    }
  }
  return matches;
}

const shiftLabel = (t: ShiftTemplate, name: string) => {
  const paid = formatHours(t.paid_minutes);
  return shiftNameHasClock(name, t.start_time, t.end_time)
    ? `${name} (${paid})`
    : `${name} · ${t.start_time}–${t.end_time} (${paid})`;
};

/** Prefer this date's coverage. Without it, use the usual shift on the
 * schedule or one named after the position, such as "Project 0900–1730". */
function usualShifts(
  rows: readonly Assignment[],
  shifts: readonly ShiftTemplate[],
) {
  const active = new Set(shifts.map((s) => s.id));
  const counts = new Map<string, Map<string, number>>();
  for (const { shift_position_id: position, shift_template_id: id } of rows) {
    if (!active.has(id)) continue;
    let byShift = counts.get(position);
    if (!byShift) {
      byShift = new Map<string, number>();
      counts.set(position, byShift);
    }
    byShift.set(id, (byShift.get(id) ?? 0) + 1);
  }
  return (position: Position, date: string) => {
    let today = "";
    for (const row of assignmentsInRange(rows, date, date)) {
      const id = row.shift_template_id;
      if (
        row.coverage_item_id === null ||
        row.shift_position_id !== position.id ||
        !active.has(id)
      )
        continue;
      // Several slots can be one shift. Different shifts need a choice.
      if (today && today !== id) return "";
      today = id;
    }
    if (today) return today;
    let best = "";
    let most = 0;
    for (const [id, count] of counts.get(position.id) ?? []) {
      if (count > most) {
        best = id;
        most = count;
      } else if (count === most) best = "";
    }
    if (most) return best;
    const name = positionName(position).toLowerCase();
    const named = shifts.filter((t) => {
      const title = t.name.toLowerCase();
      return title === name || title.startsWith(name + " ");
    });
    return only(named)?.id ?? "";
  };
}

/** Whether a shift in this schedule starts the day after its schedule date,
 * going by its row on this day, or else its first row, preferring this
 * position. */
function usuallyNextDay(
  rows: readonly Assignment[],
  shiftId: string,
  date: string,
  positionId: string,
) {
  // Both start days are legal for the same template and position. In that
  // case the manager has to choose, even when the template itself is clear.
  let offset: number | undefined;
  for (const row of assignmentsInRange(rows, date, date)) {
    if (
      row.shift_position_id !== positionId ||
      row.shift_template_id !== shiftId ||
      row.coverage_item_id === null
    )
      continue;
    if (offset !== undefined && offset !== row.coverage_start_offset_snapshot)
      return null;
    offset = row.coverage_start_offset_snapshot;
  }
  if (offset !== undefined) return offset === 1;
  const nearness = (row: Assignment) =>
    (row.schedule_date === date ? 2 : 0) +
    (row.shift_position_id === positionId ? 1 : 0);
  let nearest: Assignment | undefined;
  for (const row of rows) {
    if (row.shift_template_id !== shiftId) continue;
    if (!nearest || nearness(row) > nearness(nearest)) nearest = row;
    if (nearness(row) === 3) break;
  }
  return nearest?.coverage_start_offset_snapshot === 1;
}

/** The single item of a list, or none when there is a choice to make. */
const only = <T,>(items: readonly T[]) =>
  items.length === 1 ? items[0] : undefined;

function pickPosition(matches: readonly Match<Position>[], chosenId: string) {
  return only(matches) ?? matches.find((m) => m.record.id === chosenId);
}

interface ShiftHint {
  readonly fits: readonly ShiftTemplate[];
  readonly named: boolean;
  readonly category: boolean;
}

/** Read only markers left over after matching names and labels. */
function startDayHint(text: readonly string[]): boolean | "invalid" | null {
  const markers = text.filter((word) => offsetToken.test(word));
  if (!markers.length) return null;
  if (markers.every((word) => word === "+0d")) return false;
  if (markers.every((word) => word === "+1d")) return true;
  return "invalid";
}

/** A one-off shift on one day of a draft, outside its coverage. */
export function AddShift({
  schedule,
  roster,
  initialDate,
  initialEmployeeId = "",
  hasUndo = false,
  busy,
  loading,
  error: scheduleError,
  feedback,
  onReload,
  onAdd,
  onClose,
}: {
  schedule: Schedule;
  roster: AssignmentIndex;
  initialDate: string;
  initialEmployeeId?: string;
  hasUndo?: boolean | undefined;
  busy: boolean;
  loading: boolean;
  error: string;
  feedback: Feedback | null;
  onReload: () => void;
  onAdd: (request: Request) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const quickErrorId = useId();
  const positions = useCommandQuery("active", () => listPositions("active"));
  const templates = useCommandQuery("active", () =>
    listShiftTemplates("active"),
  );
  // One ID per dialog: a confirmation after warnings resends the same shift.
  const [assignmentId] = useState(() => crypto.randomUUID());
  const [initial] = useState({
    date: initialDate,
    positionId: "",
    shiftId: "",
    employeeId: initialEmployeeId,
  });
  const [fields, setFields] = useState(initial);
  const [timing, setTiming] = useState<boolean | null>(null);
  // An employee with no shifts can disappear from a refreshed roster.
  const [pickedName, setPickedName] = useState(() =>
    roster.employeeNames.get(initialEmployeeId),
  );
  const { date, positionId, shiftId, employeeId } = fields;
  function changeFields(next: typeof fields) {
    if (employeeId !== next.employeeId)
      setPickedName(roster.employeeNames.get(next.employeeId));
    if (
      date !== next.date ||
      positionId !== next.positionId ||
      shiftId !== next.shiftId
    )
      setTiming(null);
    setFields(next);
  }
  // Only explicit picks go here. A suggested shift can change with the date.
  const [chosen, setChosen] = useState({
    ...fields,
    date: null as string | null,
  });
  // What the quick-add text says about a field without settling it. The text
  // is unfinished when that can be a word half typed, as "Mar" is in "Maria".
  const [unsettled, setUnsettled] = useState({
    unmatched: "",
    date: "",
    employeeId: "",
    positionId: "",
    shift: null as ShiftHint | null,
    timing: null as ReturnType<typeof startDayHint>,
    unfinished: false,
  });
  function choose(change: Partial<typeof fields>) {
    const next = { ...fields, ...change };
    if ("date" in change || "positionId" in change)
      next.shiftId = resolveShift(next.positionId, next.date, unsettled.shift);
    changeFields(next);
    setChosen({ ...chosen, ...change });
    setUnsettled({
      ...unsettled,
      date: "date" in change ? "" : unsettled.date,
      employeeId: "employeeId" in change ? "" : unsettled.employeeId,
      positionId: "positionId" in change ? "" : unsettled.positionId,
      shift: "shiftId" in change ? null : unsettled.shift,
    });
  }
  const [quickText, setQuickText] = useState("");
  const { requestClose, confirmation } = useDialogDraft(
    quickText.trim() !== "" ||
      date !== initial.date ||
      positionId !== initial.positionId ||
      shiftId !== initial.shiftId ||
      employeeId !== initial.employeeId,
    "the extra shift",
    onClose,
  );
  const activePositions = useMemo(
    () => (positions.data ?? []).filter(isActive),
    [positions.data],
  );
  const shifts = useMemo(
    () => (templates.data ?? []).filter(isActive),
    [templates.data],
  );
  // Look up display labels after names and position codes. Each label has
  // its own record so the word cache keeps it separate from the full name.
  const shiftLabels = useMemo(
    () =>
      shifts.flatMap((shift) => {
        const name = shift.display_label;
        if (!name) return [];
        const parts = words(name);
        // A clock, a date or a category alone keeps its ordinary meaning.
        if (
          !parts.some(
            (part) =>
              /\p{L}/u.test(part) &&
              !smallWords.has(part) &&
              !MONTH_WORDS.has(part) &&
              !dayWord.test(part) &&
              !clockToken.test(part),
          )
        )
          return [];
        return [{ name, shift }];
      }),
    [shifts],
  );
  const positionOptions = useMemo(
    () => restrictionTargetLabels(activePositions),
    [activePositions],
  );
  const positionCodes = useMemo(
    () => positionColumnLabels(activePositions),
    [activePositions],
  );
  // A shared code can be numbered differently on a roster that uses only
  // some positions. Keep the displayed choices together, keyed by live ID.
  // Fresh records keep the word cache local to this set of labels.
  const qualifiedPositions = useMemo(() => {
    const byId = new Map(
      activePositions.map(
        (p) => [p.id, { ...p, aliases: new Set(positionNames(p)) }] as const,
      ),
    );
    const byNumber = [...byId.values()];
    if (!byId.size) return { byNumber, byTitle: byNumber };
    const suffix = / #\d+$/;
    for (const row of roster.rows) {
      const label = row.roster_position_label;
      if (!label || !suffix.test(label)) continue;
      const live = byId.get(row.shift_position_id);
      if (
        live &&
        positionName(live) === positionName(row) &&
        positionLabel(live) === positionCode(row)
      )
        live.aliases.add(label);
    }
    const byTitle = byNumber.map((p) => {
      const titles = [positionOptions.get(p.id)!, positionCodes.get(p.id)!];
      for (const title of titles) if (suffix.test(title)) p.aliases.add(title);
      return titles.every((title) => p.aliases.has(title))
        ? p
        : { ...p, aliases: new Set([...p.aliases, ...titles]) };
    });
    return { byNumber, byTitle };
  }, [activePositions, positionOptions, positionCodes, roster.rows]);
  const shiftOptions = useMemo(() => {
    const names = restrictionTargetLabels(shifts);
    return new Map(shifts.map((s) => [s.id, shiftLabel(s, names.get(s.id)!)]));
  }, [shifts]);
  const usualShift = useMemo(
    () => usualShifts(roster.rows, shifts),
    [roster.rows, shifts],
  );
  function resolveShift(
    positionId: string,
    date: string,
    hint: ShiftHint | null,
  ) {
    // A manual choice holds unless the text asks for something different.
    const manual = chosen.shiftId;
    if (manual && (!hint || hint.fits.some((s) => s.id === manual)))
      return manual;
    if (hint && (hint.named || hint.fits.length <= 1))
      return only(hint.fits)?.id ?? "";
    const position = activePositions.find((p) => p.id === positionId);
    const usual = position ? usualShift(position, date) : "";
    if (!hint || hint.fits.some((s) => s.id === usual)) return usual;
    // Of several day shifts, "Day" can still name "Day 0645–1515".
    if (!hint.category) return "";
    const byName = hint.fits.filter((s) =>
      words(s.name).includes(s.time_of_day),
    );
    return only(byName)?.id ?? "";
  }
  const staff = useMemo(
    () =>
      [...roster.employeesById.values()].sort((a, b) =>
        a.display_name.localeCompare(b.display_name),
      ),
    [roster],
  );
  const staffWords = useMemo(
    () => new Set(staff.flatMap((e) => nameWords(e, staffNames)).flat()),
    [staff],
  );
  const dayCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of assignmentsInRange(roster.rows, date, date)) {
      if (row.assigned_employee_id) {
        counts.set(
          row.assigned_employee_id,
          (counts.get(row.assigned_employee_id) ?? 0) + 1,
        );
      }
    }
    return counts;
  }, [roster.rows, date]);

  const selectedPos = activePositions.find((p) => p.id === positionId);
  const selectedShift = shifts.find((t) => t.id === shiftId);
  const selectedStaff = roster.employeesById.get(employeeId);
  const unavailableEmployee =
    employeeId && !selectedStaff
      ? `${pickedName ?? "Selected employee"} (unavailable)`
      : "";
  const error = positions.error || templates.error;
  // Keep the last form visible for copying when a refresh fails or the
  // schedule becomes read-only. Only an actual write prevents dismissal.
  const readOnly = schedule.archived_at
    ? "archived"
    : schedule.status === "final"
      ? "final"
      : "";
  const unavailable = loading || !!scheduleError || !!readOnly;
  const inRange =
    Boolean(date) && date >= schedule.start_date && date <= schedule.end_date;
  const choosesTiming =
    selectedShift !== undefined && !isOvernightShift(selectedShift);
  const requestedDay = unsettled.timing;
  const quickError = [
    unsettled.unmatched,
    unsettled.employeeId,
    unsettled.date,
    unsettled.positionId,
    unsettled.shift && !selectedShift
      ? "No single shift matches. Check the times or choose a shift below."
      : "",
    requestedDay === "invalid"
      ? "Use one start day, +0d for the same day or +1d for the next day."
      : requestedDay && selectedShift && !choosesTiming
        ? "This shift runs past midnight. Remove +1d or choose another shift."
        : "",
  ]
    .filter(Boolean)
    .join(" ");
  // Keep the typed marker separate so removing it restores the manual
  // choice or the usual start day.
  const nextDay = useMemo(
    () =>
      choosesTiming &&
      (requestedDay === "invalid"
        ? null
        : (requestedDay ??
          timing ??
          usuallyNextDay(roster.rows, shiftId, date, positionId))),
    [
      choosesTiming,
      requestedDay,
      timing,
      roster.rows,
      shiftId,
      date,
      positionId,
    ],
  );
  const ready =
    !unavailable &&
    !error &&
    !feedback?.stale &&
    !unavailableEmployee &&
    inRange &&
    Boolean(selectedPos) &&
    Boolean(selectedShift) &&
    nextDay !== null &&
    !quickError;
  const timingHint =
    nextDay === null && requestedDay !== "invalid"
      ? "This shift can start on either day. Choose one under Timing."
      : "";
  useAnnouncement(timingHint);

  // Like the other record fields, the date error is read out on leaving the
  // field, not while the date is being typed.
  const [dateTouched, setDateTouched] = useState(false);
  const dateError =
    date !== "" && !inRange
      ? `Choose a date between ${displayLocalDate(schedule.start_date)} and ${displayLocalDate(schedule.end_date)}.`
      : "";
  useAnnouncement(dateTouched ? dateError : "");
  const [quickTouched, setQuickTouched] = useState(false);
  useAnnouncement(quickTouched ? quickError : "");
  const shownQuickError =
    quickTouched || !unsettled.unfinished ? quickError : "";
  const pendingPick = unsettled.unmatched
    ? "Check Quick add"
    : unsettled.employeeId
      ? "Choose an employee"
      : "";

  function add() {
    if (!ready || busy) return;
    onAdd({
      schedule_id: schedule.id,
      expected_schedule_revision: schedule.revision,
      assignment_id: assignmentId,
      schedule_date: date,
      shift_position_id: positionId,
      shift_template_id: shiftId,
      starts_next_day: nextDay,
      employee_id: employeeId || null,
    });
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    add();
  }

  const sameDayCount = selectedStaff
    ? (dayCounts.get(selectedStaff.id) ?? 0)
    : 0;

  function applyQuickText(raw: string) {
    setQuickText(raw);
    setQuickTouched(false);
    const typed = words(raw);
    const open = typed.includes("open") || typed.includes("unassigned");
    // Without a separator or suffix, a number after a code can be a date
    // or a start time, even if the position's full name is that number.
    const candidates = raw.includes("·")
      ? qualifiedPositions.byTitle
      : typed.some(numbered)
        ? qualifiedPositions.byNumber
        : activePositions;
    // "Jan 5" is a date before Jan is a person, but not inside a longer name.
    const longNames = [
      ...(open ? [] : fullNames(typed, staff, staffNames)),
      ...fullNames(typed, shifts, shiftNames),
      ...fullNames(typed, shiftLabels, shiftNames),
      ...fullNames(typed, candidates, positionNames),
    ].filter(({ size }) => size > 1);
    const { joined, statedMonths } = joinDatesAndTimes(
      typed,
      (i) => longNames.some(({ at, size }) => i >= at && i < at + size),
      (word) =>
        isDateYear(word, schedule.start_date, schedule.end_date, (key) =>
          shifts.some((s) => s.start_time === key),
        ),
    );
    let left: readonly string[] = joined;
    // Every word is read once: a match takes its words out of what is left.
    function take<T>(match: Match<T> | undefined) {
      if (match) left = match.rest;
      return match?.record;
    }
    // Several templates can share one name. Consume the same words once
    // (including a literal "+1d") without choosing among those templates.
    function takeShiftWords(matches: readonly Match<unknown>[]) {
      const [first] = matches;
      if (
        first &&
        matches.every(
          ({ rest }) =>
            rest === first.rest ||
            rest.every((word, i) => word === first.rest[i]),
        )
      )
        left = first.rest;
    }

    // 1. Full names, then a word or two of a name that fits only one record.
    let people = open ? [] : namedInFull(left, staff, staffNames);
    let person = take(only(people));
    const withShift = left;
    const matchedShifts = namedInFull(left, shifts, shiftNames);
    takeShiftWords(matchedShifts);
    let matches = namedInFull(left, candidates, positionNames);
    // A shift such as "T3 0900–1730" also names its position.
    const implied = !matches.length && withShift !== left;
    if (implied) matches = namedInFull(withShift, candidates, positionNames);
    const match = pickPosition(matches, chosen.positionId);
    const conflictingNumber =
      match &&
      matches.length > 1 &&
      (implied ? withShift : left).some(
        (word) => numbered(word) && !match.rest.includes(word),
      );
    let position = implied ? match?.record : take(match);
    if (!open && people.length === 0) {
      people = namedInPart(left, staff, staffNames);
      person = take(only(people));
    }
    if (!matches.length) {
      matches = namedInPart(left, activePositions, positionNames);
      position = take(pickPosition(matches, chosen.positionId));
    }
    const labels = namedInFull(left, shiftLabels, shiftNames);
    takeShiftWords(labels);
    const unclearPosition = !position && matches.length > 1;
    // Even a partial match or "open" must account for the whole entry.
    // A shared name can still be waiting for a choice from the list.
    const sharedWord = (word: string, options: readonly Match<unknown>[]) =>
      options.length > 1 && options.every(({ rest }) => !rest.includes(word));
    // "An" and "To" are small words, unless somebody here is called that.
    const isSmall = (word: string) =>
      reservedWords.has(word) ||
      meridiem.test(word) ||
      ((smallWords.has(word) || word === "morning" || word === "afternoon") &&
        (open || people.length > 0 || !staffWords.has(word)));
    const stranger = left.find(
      (word) =>
        !isSmall(word) &&
        !MONTH_WORDS.has(word) &&
        !dayWord.test(word) &&
        !isoDate.test(word) &&
        !word.includes("/") &&
        !numbered(word) &&
        !offsetToken.test(word) &&
        !clockParts(word).length &&
        !sharedWord(word, people) &&
        !sharedWord(word, matches),
    );
    // "May 5 T3" names somebody called May when it names nobody else.
    if (!open && people.length === 0 && !stranger) {
      const apart = left.flatMap((word) =>
        slashDate.test(word) ? [word] : word.split("/"),
      );
      people = namedInFull(apart, staff, staffNames);
      if (people.length === 0) people = namedInPart(apart, staff, staffNames);
      if (people.length > 0) left = apart;
      person = take(only(people));
    }
    // Of several people the text fits, the one already chosen is meant.
    person ??= people.find((m) => m.record.id === chosen.employeeId)?.record;
    // A previously chosen position cannot settle a conflicting or unknown
    // suffix. Ignore numbers already taken by a staff, shift or position name.
    const unknownNumber =
      conflictingNumber ||
      left.some(
        (word) =>
          numbered(word) && (!implied || !match || match.rest.includes(word)),
      );

    // 2. Explicit times constrain even a named shift. The usual template
    // can break a tie only when it matches both ends of a supplied range.
    const clocks = left.flatMap(clockParts).map(parseFlexibleTime);
    const day = left.includes("day");
    const evening = left.includes("eve") || left.includes("evening");
    const night = left.includes("night");
    const category = day || evening || night;
    // After "3 PM", names and display labels have taken their words, a
    // remaining AM or PM still rules out starts in the other half of the day.
    const morning = left.includes("morning");
    const afternoon = left.includes("afternoon");
    const am = morning || left.includes("am");
    const pm = afternoon || left.includes("pm");
    const namedShift = matchedShifts.length > 0 || labels.length > 0;
    let shift: ShiftHint | null = null;
    if (namedShift || clocks.length || category || am || pm) {
      const choices = matchedShifts.length
        ? matchedShifts.map((m) => m.record)
        : shifts;
      const fits = choices.filter(
        (s) =>
          (!labels.length || labels.some((m) => m.record.shift.id === s.id)) &&
          clocks.length <= 2 &&
          (!clocks.length || s.start_time === clocks[0]) &&
          (clocks.length < 2 || s.end_time === clocks[1]) &&
          (!am || s.start_time < "1200") &&
          (!pm || s.start_time >= "1200") &&
          (!(morning || afternoon) || !s.is_night_shift) &&
          (!night || s.is_night_shift) &&
          (!day || s.time_of_day === "day") &&
          (!evening || s.time_of_day === "evening"),
      );
      shift = { fits, named: namedShift, category };
    }

    // 3. A date: ISO, or a weekday, a day of the month, or both, and the month
    // of that day.
    const today = localToday();
    const iso = [
      ...new Set(
        left.flatMap((word) => {
          const relative = RELATIVE_WORDS.get(word);
          if (relative !== undefined) return [moveDate(today, relative)];
          return isoDate.test(word) ? [word] : [];
        }),
      ),
    ];
    const weekdaysIn = (text: readonly string[]) => [
      ...new Set(text.flatMap((word) => WEEKDAY_WORDS.get(word) ?? [])),
    ];
    // A shift such as "Wednesday T2" names its day unless the text has another.
    const stated = weekdaysIn(left);
    const weekdays =
      stated.length || iso.length ? stated : weekdaysIn(withShift);
    // Only words left after matching names and position codes can specify
    // next week. Check that date against every other day in the text.
    const next = left.includes("next");
    const following =
      next && weekdays.length === 1 ? nextWeekday(today, weekdays[0]!) : "";
    if (following && !iso.includes(following)) iso.push(following);
    const exact = iso.length ? parseLocalDate(iso[0]!) : null;
    const dateWords = left.filter((word) => word.includes("/"));
    const dates = dateWords.map(dateParts).filter((part) => part !== null);
    const invalidYear = dates.length !== dateWords.length;
    if (exact?.ok) dates.push(exact.value);
    const days = [
      ...new Set([
        ...dates.map(({ day }) => day),
        ...left
          .filter((word) => dayWord.test(word))
          .map((word) => parseInt(word, 10)),
      ]),
    ];
    // A month apart from its day, as in "Dec Thu 17", unless it is part of a name
    // several people share.
    const looseMonths = left
      .filter((word) => people.every(({ rest }) => rest.includes(word)))
      .flatMap((word) => MONTH_WORDS.get(word) ?? []);
    const months = [
      ...new Set([
        ...dates.map(({ month }) => month),
        ...statedMonths,
        ...looseMonths,
      ]),
    ];
    const dateYears = [...new Set(dates.flatMap(({ year }) => year ?? []))];
    const monthOnly = months.length > 0 && days.length === 0;
    const oneDate =
      !invalidYear &&
      !monthOnly &&
      (!next ||
        (following >= schedule.start_date && following <= schedule.end_date)) &&
      [weekdays, days, months, dateYears].every((parts) => parts.length <= 1);
    const options =
      oneDate && !exact
        ? matchingDates(schedule, weekdays[0], days[0], months[0], dateYears[0])
        : [];
    const named =
      oneDate &&
      (exact
        ? iso.length === 1 &&
          exact.ok &&
          (!weekdays.length || localWeekday(exact.value) === weekdays[0]) &&
          iso[0]
        : (only(options) ?? options.find((date) => date === chosen.date)));
    // Only an explicit choice among the matches can settle an ambiguity.
    const unclearPerson = !person && people.length > 1;
    const unclearDate =
      !named &&
      Boolean(
        invalidYear ||
        next ||
        iso.length ||
        weekdays.length ||
        days.length ||
        monthOnly,
      );

    const nextDate =
      named || (unclearDate ? "" : (chosen.date ?? initial.date));
    const nextPosition = unknownNumber
      ? ""
      : (position?.id ??
        (unclearPosition || stranger ? "" : chosen.positionId));
    changeFields({
      date: nextDate,
      positionId: nextPosition,
      shiftId: resolveShift(nextPosition, nextDate, shift),
      employeeId:
        open || unclearPerson || stranger
          ? ""
          : (person?.id ?? chosen.employeeId),
    });
    setUnsettled({
      // Choosing a field can resolve a tie, but we can't tell which field
      // an unrecognized word was meant to change.
      unmatched: stranger
        ? `Quick add can’t match “${capitalize(stranger)}”. Correct or remove it.`
        : "",
      shift,
      timing: startDayHint(left),
      positionId: unknownNumber
        ? "That number doesn't identify one position. Choose a position below."
        : unclearPosition
          ? `${matches.length} positions match. Type the full name or choose a position below.`
          : "",
      date: !unclearDate
        ? ""
        : invalidYear
          ? "Use a date like 1/5, 1/5/27 or 1/5/2027. Years start at 0001."
          : options.length > 1
            ? `${options.length} dates match. Include the month and year, or choose a date below.`
            : "No day of this schedule fits that date. Check it, or choose the date below.",
      employeeId: unclearPerson
        ? `${people.length} people fit that name. Type more of it, or choose the employee below.`
        : "",
      unfinished:
        !/\s$/u.test(raw) &&
        (stranger
          ? stranger === typed.at(-1)
          : MONTH_WORDS.has(typed.at(-1) ?? "")),
    });
  }

  return (
    <ModalDialog
      className="dialog add-shift-dialog"
      aria-labelledby={titleId}
      busy={busy}
      onClose={requestClose}
    >
      {confirmation && <DirtySwitchDialog {...confirmation} />}
      <div className="add-shift-head">
        <h2 id={titleId} tabIndex={-1}>
          Add extra shift
        </h2>
        <span className="fine-print">
          {displayLocalDate(schedule.start_date)} –{" "}
          {displayLocalDate(schedule.end_date)}
        </span>
      </div>
      {loading ? (
        <p className="status-line">Reloading schedule…</p>
      ) : scheduleError ? (
        <LoadError
          message={`Couldn’t reload the schedule. ${scheduleError}`}
          onRetry={onReload}
        />
      ) : readOnly ? (
        <p className="notice notice-warn">
          This schedule is {readOnly}. You can’t add a shift. Copy your entry
          before closing.
        </p>
      ) : (
        <p className="field-help">
          Adds a one-off shift on a single day of this draft (for example a
          Project day or second shift of a double) without changing your weekly
          needs.
        </p>
      )}

      <div className="nlp-quick-box">
        <label htmlFor="nlp-quick-add">
          Quick add
          {!unavailable &&
            " (type staff, position, day and shift, then press Enter)"}
        </label>
        <input
          id="nlp-quick-add"
          type="text"
          className="nlp-quick-input"
          placeholder="e.g. Maria T3 Thu 17 Day  or  Open Buyer Fri 18"
          value={quickText}
          disabled={!positions.data || !templates.data}
          // Unlike disabling it, this keeps focus here if the add is refused.
          readOnly={busy || unavailable}
          aria-invalid={shownQuickError ? true : undefined}
          aria-describedby={shownQuickError ? quickErrorId : undefined}
          onChange={(e) => applyQuickText(e.target.value)}
          onBlur={() => setQuickTouched(true)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (e.repeat) return;
            setQuickTouched(true);
            add();
          }}
        />
        {shownQuickError && (
          <span id={quickErrorId} className="field-error">
            {shownQuickError}
          </span>
        )}
      </div>

      {/* Live magnet preview using semantic time-of-day accent */}
      <div
        className={`add-shift-preview${selectedShift ? ` ${timeOfDayClass[selectedShift.time_of_day]}` : ""}`}
      >
        <div className="add-shift-preview-main">
          <strong>
            {selectedStaff?.display_name ||
              unavailableEmployee ||
              pendingPick ||
              "Open shift"}
            {selectedPos && (
              <span title={positionTitle(selectedPos)}>
                {" "}
                · {positionCodes.get(selectedPos.id)}
              </span>
            )}
          </strong>
          <span className="fine-print">
            {inRange ? displayLocalDate(date) : "Pick a date in range"}
            {inRange && nextDay
              ? `, starts ${displayLocalDate(moveDate(date, 1))}`
              : ""}
            {selectedShift
              ? ` · ${shiftOptions.get(selectedShift.id)}`
              : " · Choose a position and shift"}
            {timingHint && ` · ${timingHint}`}
          </span>
        </div>
        {selectedStaff
          ? inRange && (
              <span className={sameDayCount > 0 ? "tag tag-warn" : "tag"}>
                {sameDayCount > 0
                  ? `Already working ${sameDayCount} shift${sameDayCount === 1 ? "" : "s"}`
                  : "No other shift this day"}
              </span>
            )
          : !employeeId &&
            !pendingPick && <span className="tag">Unassigned</span>}
      </div>

      {error ? (
        <LoadError
          message={error}
          onRetry={() => {
            positions.reload();
            templates.reload();
          }}
        />
      ) : (
        <form id="add-shift-form" onSubmit={submit}>
          <fieldset
            disabled={busy || unavailable}
            className="emp-plain-fieldset"
          >
            <div className="fields add-shift-fields">
              <label>
                Date
                <input
                  type="date"
                  required
                  min={schedule.start_date}
                  max={schedule.end_date}
                  aria-invalid={date !== "" && !inRange ? true : undefined}
                  value={date}
                  onChange={(e) => choose({ date: e.target.value })}
                  onBlur={() => setDateTouched(true)}
                />
                {dateError && <span className="field-error">{dateError}</span>}
              </label>
              <label>
                Position
                <select
                  required
                  disabled={!templates.data}
                  value={positionId}
                  onChange={(e) => choose({ positionId: e.target.value })}
                >
                  <option value="" disabled>
                    {positions.data ? "Choose a position" : "Loading…"}
                  </option>
                  {activePositions.map((p) => (
                    <option value={p.id} key={p.id}>
                      {positionOptions.get(p.id)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Shift
                <select
                  required
                  value={shiftId}
                  onChange={(e) => choose({ shiftId: e.target.value })}
                >
                  <option value="" disabled>
                    {templates.data ? "Choose a shift" : "Loading…"}
                  </option>
                  {shifts.map((t) => (
                    <option value={t.id} key={t.id}>
                      {shiftOptions.get(t.id)}
                    </option>
                  ))}
                </select>
              </label>
              {choosesTiming && (
                <label>
                  Timing
                  <select
                    required
                    value={
                      nextDay === null
                        ? ""
                        : nextDay
                          ? timings[2].value
                          : timings[0].value
                    }
                    onChange={(e) => {
                      setTiming(e.target.value === timings[2].value);
                      setUnsettled({ ...unsettled, timing: null });
                    }}
                  >
                    {nextDay === null && (
                      <option value="" disabled>
                        Choose a start day
                      </option>
                    )}
                    {[timings[0], timings[2]].map((t) => (
                      <option value={t.value} key={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Staff member
                <select
                  value={employeeId}
                  onChange={(e) => choose({ employeeId: e.target.value })}
                >
                  <option value="">Leave open</option>
                  {unavailableEmployee && (
                    <option value={employeeId} disabled>
                      {unavailableEmployee}
                    </option>
                  )}
                  {staff.map((e) => {
                    const working = dayCounts.get(e.id) ?? 0;
                    return (
                      <option value={e.id} key={e.id}>
                        {e.display_name}
                        {working > 0
                          ? ` (working ${working} shift${working === 1 ? "" : "s"} this day)`
                          : ""}
                      </option>
                    );
                  })}
                </select>
                {unavailableEmployee && !unavailable && (
                  <span className="field-error">
                    Choose an active person or leave the shift open.
                  </span>
                )}
              </label>
            </div>
          </fieldset>
        </form>
      )}

      {!unavailable && hasUndo && (
        <p className="field-help add-shift-undo-note">
          Adding an extra shift clears earlier undo history.
        </p>
      )}

      {!unavailable && feedback?.failed && (
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={onReload}
          reloadLabel="Reload schedule"
        />
      )}

      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={requestClose}
        >
          Cancel
        </button>
        <button
          type="submit"
          form="add-shift-form"
          className="btn btn-primary"
          disabled={!ready}
          aria-disabled={busy || undefined}
        >
          {busy ? "Adding…" : "Add shift"}
        </button>
      </div>
    </ModalDialog>
  );
}
