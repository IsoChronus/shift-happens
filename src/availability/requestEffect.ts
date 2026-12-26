import { MAX_DAYS, shiftsSentence } from "../inbox/requestText";
import type { RequestCheck } from "../inbox/useRequestChecks";
import { andList, datesText, daysBetween } from "../inbox/words";
import {
  affectedShifts,
  listPto,
  type AffectedShift,
  type Entry,
  type PtoEntry,
} from "../lib/availabilityPto";
import { labelPositionsBeside, positionLabel } from "../lib/board";
import { readCommandResult } from "../lib/ipc";
import { displayLocalDate, moveDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import {
  approvalOverlap,
  approvedWindows,
  lastTouchedDate,
  overlappingCoworkerIds,
  overlappingEntries,
  ownTimeOffConflict,
} from "./intervalPreview";
import { barKind, nightStaffAwayOn, type NightHours } from "./timeOffBars";
import { daysFrom } from "./timeOffWeeks";

/** Impact plans also include unaffected copies, so count only actual hits. */
export function affectedSchedules(shifts: readonly AffectedShift[]) {
  const count = new Set(shifts.map((shift) => shift.schedule_id)).size;
  return count > 1 ? ` across ${count} schedules` : "";
}

/** Recheck just this employee before approving from the list or moving a request. */
export async function requestConflicts(entry: PtoEntry) {
  const [shifts, approvals] = await Promise.all([
    affectedShifts(entry),
    listPto(
      {
        employee_id: entry.employee_id,
        filter: "active",
        start_date: entry.start_date,
        end_date: lastTouchedDate(entry),
        omit_notes: true,
      },
      "approved",
    ).then(readCommandResult),
  ]);
  const windows = approvedWindows(approvals, () => true);
  const own = !overlappingEntries(entry, windows, entry.id).next().done;
  return { shifts, own };
}

/** With no requests, only night staffing needs the calendar's absences. */
export function awayWindows(
  entries: readonly Entry[],
  names: ReadonlyMap<string, string> | null,
  nightStaff: ReadonlySet<string>,
) {
  const staff = names ?? nightStaff;
  const blocking = entries
    .filter((entry) => {
      const kind = barKind(entry);
      return kind === "off" || kind === "away";
    })
    .sort((a, b) => a.start_date.localeCompare(b.start_date));
  const windows = approvedWindows(blocking, (id) => staff.has(id));
  if (!names) return { off: [], away: [], night: windows };
  // Each subset stays in start order. The running latest end remains a
  // safe upper bound when skipping expired entries in any of them.
  return {
    off: windows.filter(({ entry }) => "status" in entry),
    away: windows.filter(({ entry }) => !("status" in entry)),
    night: windows.filter(({ entry }) => nightStaff.has(entry.employee_id)),
  };
}

/** What is known about the days the requests ask for. */
export interface Surroundings {
  /** Null when it couldn't be read. */
  readonly windows: ReturnType<typeof awayWindows> | null;
  /** The requests still waiting for an answer, the one asked about included. */
  readonly asked: ReturnType<typeof approvedWindows>;
  /** Active staff only. */
  readonly names: ReadonlyMap<string, string>;
  readonly nightStaff: ReadonlySet<string>;
  readonly nightHours: NightHours | null;
  /** Open shifts on an operational date: "none" without a schedule, null when
   * they aren't loaded. */
  readonly openShiftsOn: (
    date: string,
  ) => readonly Assignment[] | "none" | null;
}

/** Longer lists of people become a number. */
const NAMED = 3;

export const requestDates = (entry: PtoEntry) =>
  daysFrom(
    entry.start_date,
    Math.min(
      daysBetween(entry.start_date, lastTouchedDate(entry)) + 1,
      MAX_DAYS,
    ),
  ).map((day) => day.date);

function peopleSentences(
  entry: PtoEntry,
  { windows, asked: requests, names }: Surroundings,
) {
  if (!windows) return ["Couldn't check who else is away."];
  const named = (ids: ReadonlySet<string>) =>
    ids.size > NAMED
      ? plural(ids.size, "other person", "other people")
      : andList([...ids].map((id) => names.get(id) ?? "Employee"));
  const verb = (ids: ReadonlySet<string>) => (ids.size === 1 ? "is" : "are");
  const { own, coworkers: off } = approvalOverlap(entry, windows.off, entry.id);
  const away = new Set(
    [...overlappingCoworkerIds(entry, windows.away)].filter(
      (id) => !off.has(id),
    ),
  );
  const asked = overlappingCoworkerIds(entry, requests);
  const parts = own ? [ownTimeOffConflict] : [];
  if (off.size) parts.push(`${named(off)} ${verb(off)} off at the same time.`);
  if (away.size)
    parts.push(
      `${named(away)} cannot work ${entry.start_date === entry.end_date ? "that day" : "then"} either.`,
    );
  if (!off.size && !away.size) parts.push("Nobody else is off.");
  if (asked.size) parts.push(`${named(asked)} also asked for time off then.`);
  return parts;
}

function openSentence(
  dates: readonly string[],
  openShiftsOn: Surroundings["openShiftsOn"],
) {
  const open = dates.flatMap((date) => {
    const shifts = openShiftsOn(date);
    return shifts && shifts !== "none" ? shifts : [];
  });
  if (!open.length) return [];
  const rows = open.some((row) => row.schedule_id !== open[0]!.schedule_id)
    ? labelPositionsBeside([], open)
    : open;
  const codes = [...new Set(rows.map(positionLabel))];
  const what =
    codes.length > NAMED
      ? `${plural(open.length, "shift")} are`
      : codes.length === 1 && open.length > 1
        ? `${open.length} ${codes[0]} shifts are`
        : `${andList(codes)} ${codes.length === 1 ? "is" : "are"}`;
  const when = datesText(open.map((shift) => shift.schedule_date));
  return [`${what} still open, ${when}.`];
}

/** How many night staff would be left, on the nights with the fewest. */
function nightSentence(
  entry: PtoEntry,
  requested: readonly string[],
  { windows, nightStaff, nightHours }: Surroundings,
  awayByNight: Map<string, ReadonlySet<string>>,
) {
  if (!windows || !nightHours || !nightStaff.has(entry.employee_id)) return [];
  // The night before ends on the first requested morning.
  const nightBefore = moveDate(entry.start_date, -1);
  const dates = nightBefore ? [nightBefore, ...requested] : requested;
  const own = approvedWindows([entry], () => true);
  let most = 0;
  let worst: string[] = [];
  for (const date of dates) {
    // Only the nights this request adds an absence to.
    if (!nightStaffAwayOn(own, date, nightHours).size) continue;
    let others = awayByNight.get(date);
    if (!others) {
      others = nightStaffAwayOn(windows.night, date, nightHours);
      // Keep at most one request's date limit plus its prior night.
      if (awayByNight.size === MAX_DAYS + 1)
        awayByNight.delete(awayByNight.keys().next().value!);
      awayByNight.set(date, others);
    }
    if (others.has(entry.employee_id)) continue;
    const away = others.size + 1;
    if (away < most) continue;
    if (away > most) worst = [];
    most = away;
    worst.push(date);
  }
  return worst.length
    ? [
        `Leaves ${nightStaff.size - most} of ${nightStaff.size} night staff, ${datesText(worst)}.`,
      ]
    : [];
}

/** What approving would do, in a few short sentences. */
export function requestEffect(
  entry: PtoEntry,
  check: RequestCheck | "skipped" | undefined,
  around: Surroundings,
  dates: readonly string[],
  awayByNight: Map<string, ReadonlySet<string>>,
) {
  if (!check) return "Checking the schedule…";
  const partial = dates.at(-1) !== lastTouchedDate(entry);
  const planned = dates.some((date) => around.openShiftsOn(date) !== "none");
  const shifts =
    check === "skipped"
      ? "Open the details to see which shifts it falls on."
      : check.shifts?.length === 0 && !partial && !planned
        ? "There is no schedule for these dates yet."
        : shiftsSentence(entry, check.shifts, false);
  return [
    shifts,
    ...peopleSentences(entry, around),
    ...(partial
      ? [
          `Open shifts and night staffing checked only through ${displayLocalDate(dates.at(-1)!)}.`,
        ]
      : []),
    ...openSentence(dates, around.openShiftsOn),
    ...nightSentence(entry, dates, around, awayByNight),
  ].join(" ");
}
