import { dayTitle as dayText, rangeWithYear } from "../lib/calendar";
import { localTimeMinutes, parseLocalTime } from "../lib/localTime";
import type { Entry, EntryData } from "../lib/availabilityPto";
import {
  addLocalDays,
  calendarRange,
  moveDate,
  formatLocalDate,
  localDateOrdinal,
  parseLocalDate,
} from "../lib/localDate";

/**
 * What an entry covers, in words, or what to fix before it can be saved.
 * A full day runs to midnight; a partial day repeats the same hours on every
 * date in the range, and an end time before the start time ends the next day.
 */
export function intervalPreview(data: EntryData): string {
  const first = parseLocalDate(data.start_date);
  const last = parseLocalDate(data.end_date);
  if (!first.ok || !last.ok || data.start_date > data.end_date)
    return "Choose a first and last date. The last date can't be before the first.";
  const oneDay = data.start_date === data.end_date;
  const dayAfterLast = addLocalDays(last.value, 1);
  const currentYear = String(new Date().getFullYear()).padStart(4, "0");
  const showYear =
    data.start_date.slice(0, 4) !== data.end_date.slice(0, 4) ||
    data.start_date.slice(0, 4) !== currentYear;
  const formatDay = (iso: string) =>
    showYear ? `${dayText(iso)}, ${iso.slice(0, 4)}` : dayText(iso);
  const from = formatDay(data.start_date);
  const to = formatDay(data.end_date);
  if (data.is_full_day) {
    if (!dayAfterLast.ok) return "Choose a last date before 9999-12-31.";
    return oneDay ? `All day on ${from}.` : `All day from ${from} to ${to}.`;
  }
  const { start_time: start, end_time: end } = data;
  if (!start || !end || start === end)
    return "Choose a start and end time. They can't be the same.";
  const dates = oneDay ? `on ${from}` : `on each date from ${from} to ${to}`;
  if (end === "0000") return `${start}–midnight ${dates}.`;
  if (end > start) return `${start}–${end} ${dates}.`;
  if (!dayAfterLast.ok) return "Choose a last date before 9999-12-31.";
  const nextIso = formatLocalDate(dayAfterLast.value);
  const until =
    showYear || nextIso.slice(0, 4) !== data.end_date.slice(0, 4)
      ? `${dayText(nextIso)}, ${nextIso.slice(0, 4)}`
      : dayText(nextIso);
  return oneDay
    ? `${start}–${end} overnight, starting ${from} and ending ${until}.`
    : `${start}–${end} overnight, starting ${dates}. The last one ends ${until}.`;
}

export function previousDate(date: string) {
  return moveDate(date, -1) || date;
}

/** Source dates repeat inclusively. Midnight itself belongs to neither
 * the preceding shift's carry-over nor the previous day's PTO. */
export function lastTouchedDate(entry: EntryData) {
  if (
    !entry.start_time ||
    !entry.end_time ||
    entry.end_time === "0000" ||
    entry.end_time >= entry.start_time
  )
    return entry.end_date;
  return moveDate(entry.end_date, 1) || entry.end_date;
}

export const touches = (entry: EntryData, from: string, to: string) =>
  entry.start_date <= to && lastTouchedDate(entry) >= from;

/** One read for separated requests. The calendar checks night coverage too,
 * so it needs the adjoining days. The Inbox only compares actual absences. */
export function requestBounds(
  entries: readonly EntryData[],
  includeNights: boolean,
) {
  const dates = entries
    .map((entry): [string, string] => {
      const last = lastTouchedDate(entry);
      return includeNights
        ? [previousDate(entry.start_date), moveDate(last, 1) || last]
        : [entry.start_date, last];
    })
    .sort(([a], [b]) => a.localeCompare(b));
  const ranges: [string, string][] = [];
  for (const pair of dates) {
    const previous = ranges.at(-1);
    if (!previous || pair[0] > previous[1]) ranges.push(pair);
    else if (pair[1] > previous[1]) previous[1] = pair[1];
  }
  return {
    start_date: ranges[0]?.[0] ?? "",
    end_date: ranges.at(-1)?.[1] ?? "",
    ...(ranges.length > 1 ? { date_ranges: ranges } : {}),
  };
}

export function entryHours(entry: Pick<EntryData, "start_time" | "end_time">) {
  if (!entry.start_time || !entry.end_time) return "All day";
  if (entry.end_time === "0000") return `${entry.start_time}–0000`;
  return `${entry.start_time}–${entry.end_time}${entry.end_time < entry.start_time ? " overnight" : ""}`;
}

/** Requests from different years or different hours can appear side by side. */
export function entryPeriod(
  entry: Pick<EntryData, "start_date" | "end_date" | "start_time" | "end_time">,
) {
  const dates = rangeWithYear(entry.start_date, entry.end_date, dayText);
  return `${dates} · ${entryHours(entry)}`;
}

/** Describe only the part of a repeating entry that falls on this calendar day. */
export function entryHoursOnDate(entry: EntryData, date: string) {
  const { start_time: start, end_time: end } = entry;
  if (!start || !end || end > start) return entryHours(entry);
  const parts = [];
  if (date > entry.start_date && end !== "0000") parts.push(`0000–${end}`);
  if (date <= entry.end_date) parts.push(`${start}–midnight`);
  return parts.join(" and ");
}

/** Index ascending dates once, including overnight carry-in. A board can leave
 * days out, so an entry may start or end on a day that is not listed. */
export function entryDatesInWindow(dates: readonly string[]) {
  const range = calendarRange(dates);
  return (entry: EntryData, last = lastTouchedDate(entry)) =>
    range(entry.start_date, last);
}

// Compare the repeated windows without expanding a long absence into days.
// Only the same source date or an adjacent one can overlap.
function entryWindow(entry: EntryData) {
  const first = parseLocalDate(entry.start_date);
  const last = parseLocalDate(entry.end_date);
  if (!first.ok || !last.ok) throw new Error("Invalid absence dates.");
  const start = parseLocalTime(entry.start_time ?? "0000");
  const end = parseLocalTime(entry.end_time ?? "0000");
  if (!start.ok || !end.ok) throw new Error("Invalid absence times.");
  const from = localTimeMinutes(start.value);
  const to = localTimeMinutes(end.value);
  return {
    first: localDateOrdinal(first.value),
    last: localDateOrdinal(last.value),
    from,
    to: to <= from ? to + 1440 : to,
  };
}

function windowsOverlap(
  left: ReturnType<typeof entryWindow>,
  right: ReturnType<typeof entryWindow>,
) {
  for (let offset = -1; offset <= 1; offset++) {
    // right's source day = left's source day + offset.
    if (
      left.first + offset <= right.last &&
      left.last + offset >= right.first &&
      left.from < right.to + offset * 1440 &&
      right.from + offset * 1440 < left.to
    )
      return true;
  }
  return false;
}

/** A batch must also exclude overlapping requests by the same person. */
export function overlappingRequestIds(
  entries: readonly (EntryData & { id: string })[],
) {
  const requests = entries.map((entry) => ({
    id: entry.id,
    window: entryWindow(entry),
  }));
  const conflicts = new Set<string>();
  for (const [i, left] of requests.entries()) {
    for (let j = i + 1; j < requests.length; j++) {
      const right = requests[j]!;
      if (windowsOverlap(left.window, right.window)) {
        conflicts.add(left.id);
        conflicts.add(right.id);
      }
    }
  }
  return conflicts;
}

// Entries have to be in start-date order, as list_pto returns them. Parse each
// interval just once.
type SavedEntry = EntryData & { readonly id: string };
export function approvedWindows<T extends SavedEntry>(
  entries: readonly T[],
  active: (id: string) => boolean,
) {
  let latestEnd = -Infinity;
  const approved = [];
  for (const p of entries) {
    if (!active(p.employee_id)) continue;
    const window = entryWindow(p);
    // End dates need not be sorted. Keep the furthest end seen so far
    // so a long absence cannot be skipped behind several short ones.
    latestEnd = Math.max(latestEnd, window.last);
    approved.push({
      entry: p,
      window,
      latestEnd,
    });
  }
  return approved;
}

/** All matching entries, including the requester's own approved time off
 * and overnight carry-in. Coworker counts exclude the requester below. */
export function overlappingEntries<T extends SavedEntry>(
  entry: EntryData,
  approved: ReturnType<typeof approvedWindows<T>>,
  editedId?: string,
) {
  return overlappingWindow<T>(entryWindow(entry), approved, editedId);
}

function* overlappingWindow<T extends SavedEntry>(
  window: ReturnType<typeof entryWindow>,
  approved: ReturnType<typeof approvedWindows<T>>,
  editedId?: string,
) {
  // Skip expired entries for each request, allowing one day for overnight PTO.
  let first = 0,
    limit = approved.length;
  while (first < limit) {
    const mid = Math.floor((first + limit) / 2);
    if (approved[mid]!.latestEnd + 1 < window.first) first = mid + 1;
    else limit = mid;
  }
  for (let i = first; i < approved.length; i++) {
    const other = approved[i]!;
    if (other.window.first > window.last + 1) break;
    if (other.window.last + 1 < window.first || other.entry.id === editedId)
      continue;
    if (windowsOverlap(window, other.window)) yield other.entry;
  }
}

export const ownTimeOffConflict =
  "This overlaps time off already approved for the same person.";

export function approvalOverlap(
  entry: EntryData,
  approved: ReturnType<typeof approvedWindows>,
  editedId?: string,
) {
  const coworkers = new Set<string>();
  for (const other of overlappingEntries(entry, approved, editedId))
    coworkers.add(other.employee_id);
  const own = coworkers.delete(entry.employee_id);
  return { own, coworkers };
}

export type ApprovalOverlap = ReturnType<typeof approvalOverlap>;

export function overlappingCoworkerIds(
  entry: EntryData,
  approved: ReturnType<typeof approvedWindows>,
  editedId?: string,
) {
  return approvalOverlap(entry, approved, editedId).coworkers;
}

/** Compare the original request and proposed dates on the same basis.
 * One person can have both approved leave and unavailable hours. A block
 * on the requester is fine, but their own approved leave rules out a move. */
export function absenceOverlap(
  entry: EntryData,
  windows: readonly ReturnType<typeof approvedWindows<Entry>>[],
) {
  const window = entryWindow(entry);
  const coworkers = new Set<string>();
  let own = false;
  for (const blocked of windows) {
    for (const other of overlappingWindow<Entry>(window, blocked)) {
      if (other.employee_id !== entry.employee_id)
        coworkers.add(other.employee_id);
      else if ("status" in other && other.status === "approved") own = true;
    }
  }
  return { own, away: coworkers.size };
}
