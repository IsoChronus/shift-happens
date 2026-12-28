import { appendToGroup, groupBy } from "../lib/grouping";
import {
  type approvedWindows,
  overlappingEntries,
  ownTimeOffConflict,
} from "../availability/intervalPreview";
import type { AffectedShift, PtoEntry } from "../lib/availabilityPto";
import { positionLabel } from "../lib/board";
import { scheduleHref } from "../lib/schedules";
import { plural } from "../lib/text";
import { andList, datesText, dayText, daysBetween } from "./words";

/** What approving means for the schedule. `shifts` is null when the check
 * failed. A decision never changes assignments, so the shifts still have to be
 * moved by hand afterwards. */
export function shiftsSentence(
  entry: PtoEntry,
  shifts: readonly AffectedShift[] | null,
  approved: boolean,
) {
  if (!shifts) return "Couldn't check the schedule.";
  if (!shifts.length)
    return entry.start_date !== entry.end_date
      ? "No shifts to move."
      : entry.is_full_day
        ? "No shift that day."
        : "No shift at that time.";
  const codes = [...new Set(shifts.map(positionLabel))];
  const dates = datesText(
    shifts.map((shift) => shift.actual_start_datetime.slice(0, 10)),
  );
  const count =
    codes.length === 1
      ? plural(shifts.length, `${codes[0]!} shift`)
      : codes.length <= 3
        ? `${plural(shifts.length, "shift")} (${andList(codes)})`
        : plural(shifts.length, "shift");
  const separator = dates.startsWith("across ") ? " " : ", ";
  return approved
    ? `${count} to move${separator}${dates}.`
    : `Approving leaves ${count} to move${separator}${dates}.`;
}

/** Opens the first shift to move, on its schedule. */
export function firstShiftHref(shifts: readonly AffectedShift[]) {
  const first = shifts.reduce<AffectedShift | null>(
    (earliest, shift) =>
      earliest && earliest.actual_start_datetime <= shift.actual_start_datetime
        ? earliest
        : shift,
    null,
  );
  return (
    first &&
    `${scheduleHref(first.schedule_id)}&assignment=${encodeURIComponent(first.id)}`
  );
}

/** About ten years: longer than any real absence. A request with a mistyped
 * year can last thousands, too many to go through day by day. */
export const MAX_DAYS = 3660;

/** When a coworker is off, measured against the request's own dates. */
function offDuring(entry: PtoEntry, theirs: readonly PtoEntry[]) {
  const length = daysBetween(entry.start_date, entry.end_date) + 1;
  if (!entry.is_full_day)
    return length === 1 ? "also off at that time" : "also off then";
  // list_pto returns start-date order. Merge full days without enumerating
  // every date, even for a request spanning many years.
  let first = "";
  let last = "";
  let partial = false;
  let gap = false;
  for (const other of theirs) {
    if (!other.is_full_day) {
      partial = true;
      continue;
    }
    const start =
      other.start_date < entry.start_date ? entry.start_date : other.start_date;
    const end =
      other.end_date > entry.end_date ? entry.end_date : other.end_date;
    if (!first) first = start;
    if (last && daysBetween(last, start) > 1) gap = true;
    if (end > last) last = end;
  }
  if (!first)
    return length === 1
      ? "off for part of that day"
      : "off for part of that time";
  if (!gap && first === entry.start_date && last === entry.end_date)
    return length === 1
      ? "also off that day"
      : length === 2
        ? "off both days"
        : "off the whole time";
  if (partial) return "off for part of that time";
  if (gap) return "off some of those days";
  if (first === last) return `off ${dayText(first)}`;
  if (first === entry.start_date) return `off until ${dayText(last)}`;
  return last === entry.end_date
    ? `off from ${dayText(first)}`
    : `off ${dayText(first)} to ${dayText(last)}`;
}

const NAMED_COWORKERS = 3;

/** Which approvals overlap this request, grouped without parsing them again. */
export function coworkersImpact(
  entry: PtoEntry,
  approved: ReturnType<typeof approvedWindows<PtoEntry>>,
  names: ReadonlyMap<string, string>,
): { readonly text: string; readonly hasOwnOverlap: boolean } {
  const matches = groupBy(
    overlappingEntries(entry, approved, entry.id),
    (other) => other.employee_id,
  );
  const hasOwnOverlap = matches.delete(entry.employee_id);
  const own = hasOwnOverlap ? ownTimeOffConflict : "";
  if (!matches.size)
    return { text: own || "No other time off.", hasOwnOverlap };
  const prefix = own ? `${own} ` : "";
  if (matches.size > NAMED_COWORKERS)
    return {
      text: `${prefix}${plural(matches.size, "other person", "other people")} are off then too.`,
      hasOwnOverlap,
    };
  const byPhrase = new Map<string, string[]>();
  for (const [id, theirs] of matches) {
    const phrase = offDuring(entry, theirs);
    appendToGroup(byPhrase, phrase, names.get(id)!);
  }
  return {
    text:
      prefix +
      [...byPhrase]
        .map(
          ([phrase, people]) =>
            `${andList(people)} ${people.length === 1 ? "is" : "are"} ${phrase}`,
        )
        .join(". ") +
      ".",
    hasOwnOverlap,
  };
}

export function coworkersSentence(
  entry: PtoEntry,
  approved: ReturnType<typeof approvedWindows<PtoEntry>>,
  names: ReadonlyMap<string, string>,
) {
  return coworkersImpact(entry, approved, names).text;
}
