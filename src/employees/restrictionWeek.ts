/** Which parts of a usual week a person's restrictions leave open. */
import { mondayFirst, weekdayLabels } from "../lib/calendar";
import type {
  EmployeeData,
  EmployeeRestriction,
  RestrictionData,
  TimeOfDay,
} from "../lib/employees";
import type { Weekday } from "../lib/ipc";
import type { Assignment } from "../lib/schedules";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { canWorkShiftType, worksField } from "../lib/timeOfDay";
import { isWholeDayBlock, restrictionDescription, WHOLE_DAY } from "./format";

export interface Band {
  id: TimeOfDay;
  start: string;
  end: string;
  startsNextDay?: boolean;
}

export const MATRIX_BANDS: readonly Band[] = [
  { id: "day", start: "0700", end: "1500" },
  { id: "evening", start: "1500", end: "2300" },
  { id: "night", start: "2300", end: "0700" },
];

const formatHHMM = (minutes: number) => {
  const m = ((minutes % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}${String(m % 60).padStart(2, "0")}`;
};

/** Derive band start/end times from the unit's active templates when present,
 * falling back to standard 8h spans if a band has no active templates. */
export function effectiveBands(
  templates: readonly ShiftTemplate[],
): readonly Band[] {
  return MATRIX_BANDS.map((base) => {
    const matching = templates.filter((t) => t.time_of_day === base.id);
    if (matching.length === 0) return base;
    let minFrom = Infinity;
    let maxTo = -Infinity;
    for (const t of matching) {
      const nextDay =
        (base.id === "night" || t.is_night_shift) && t.start_time < "1200";
      const from = (nextDay ? DAY : 0) + clockMinutes(t.start_time);
      const rawTo = (nextDay ? DAY : 0) + clockMinutes(t.end_time);
      const to = rawTo <= from ? rawTo + DAY : rawTo;
      if (from < minFrom) minFrom = from;
      if (to > maxTo) maxTo = to;
    }
    if (!Number.isFinite(minFrom) || !Number.isFinite(maxTo)) return base;
    if (maxTo - minFrom >= DAY) return base;
    const start = formatHHMM(minFrom);
    const end = formatHHMM(maxTo);
    return start === end
      ? base
      : { id: base.id, start, end, startsNextDay: minFrom >= DAY };
  });
}

export function bandHours({ start, end, startsNextDay }: Band) {
  return `${start}–${end}${end < start ? " (ends next day)" : startsNextDay ? " (next day)" : ""}`;
}

/** Compact clock span derived from the exact effective band used by actions. */
export function bandLabelSpan({ start, end }: Band) {
  if (start.endsWith("00") && end.endsWith("00"))
    return `${start.slice(0, 2)}–${end.slice(0, 2)}`;
  return `${start.slice(0, 2)}:${start.slice(2)}–${end.slice(0, 2)}:${end.slice(2)}`;
}

export const nameList = new Intl.ListFormat("en-US", { type: "conjunction" });

/** What a restriction blocks, apart from its status and note. */
export type Rule = Omit<RestrictionData, "active_status" | "notes">;

export const bandRule = (band: Band): Rule => ({
  restriction_kind: "time_of_day_block",
  time_of_day: band.id,
  weekday: null,
  start_time: null,
  end_time: null,
});
export const hoursRule = (
  weekday: Weekday,
  hours: Pick<Band, "start" | "end" | "startsNextDay">,
): Rule => ({
  restriction_kind: "recurring_day_time_block",
  time_of_day: null,
  // Restrictions use the calendar day, even for a next-day operational shift.
  weekday: hours.startsNextDay
    ? mondayFirst[(mondayFirst.indexOf(weekday) + 1) % 7]!
    : weekday,
  start_time: hours.start,
  end_time: hours.end,
});
export const sameRule = (a: Rule, b: Rule) =>
  a.restriction_kind === b.restriction_kind &&
  a.time_of_day === b.time_of_day &&
  a.weekday === b.weekday &&
  a.start_time === b.start_time &&
  a.end_time === b.end_time;

export const dayNames = (items: readonly RestrictionData[]) =>
  nameList.format(
    items.flatMap((r) => (r.weekday ? weekdayLabels[r.weekday] : [])),
  );

const DAY = 24 * 60;
const WEEK = 7 * DAY;
const clockMinutes = (hhmm: string) =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2));

interface Span {
  from: number;
  to: number;
}
/** Minutes since Monday 0000. An end before the start is on the next day. */
function weekSpan(dayIndex: number, start: string, end: string): Span {
  const from = dayIndex * DAY + clockMinutes(start);
  const to = dayIndex * DAY + clockMinutes(end);
  return { from, to: to < from ? to + DAY : to };
}
/** Sunday night runs into Monday, so the week wraps around. */
const overlaps = (a: Span, b: Span) =>
  [-WEEK, 0, WEEK].some(
    (shift) => a.from + shift < b.to && b.from < a.to + shift,
  );

/**
 * What the active restrictions leave open in one cell. As in scheduling, a
 * weekday block rules out every shift it overlaps, even by a few minutes.
 */
function matrixCell(
  active: readonly EmployeeRestriction[],
  templates: readonly { template: ShiftTemplate; eligible: boolean }[],
  blocks: readonly { record: EmployeeRestriction; span: Span }[],
  weekday: Weekday,
  band: Band,
  profileBlocked: boolean,
) {
  const find = (rule: Rule) => active.find((r) => sameRule(r, rule));
  const wholeBand = find(bandRule(band));
  const exact = find(hoursRule(weekday, band));
  /** The restriction a click on this cell removes. */
  const own = wholeBand ?? exact ?? find(hoursRule(weekday, WHOLE_DAY));

  const day = mondayFirst.indexOf(weekday);
  const shifts = templates.map(({ template: t, eligible }) => {
    // A night shift that starts after midnight belongs to the night before.
    const nextDay =
      (band.id === "night" || t.is_night_shift) && t.start_time < "1200";
    return {
      span: weekSpan(nextDay ? day + 1 : day, t.start_time, t.end_time),
      eligible,
    };
  });
  // With no active shift of this type, the hours in the label stand in.
  if (shifts.length === 0)
    shifts.push({
      span: weekSpan(day, band.start, band.end),
      eligible: !profileBlocked,
    });

  // `own` counts even if it misses every shift, so a click can still remove it.
  const hits = blocks.filter(
    (b) => b.record === own || shifts.some((s) => overlaps(s.span, b.span)),
  );
  const blockedShifts = shifts.filter(
    (s) => !s.eligible || hits.some((b) => overlaps(s.span, b.span)),
  );
  const state =
    wholeBand || blockedShifts.length === shifts.length
      ? "blocked"
      : hits.length > 0 || blockedShifts.length > 0
        ? "partly"
        : "open";
  return {
    state,
    // The row uses the operational weekday, but a saved shift may actually
    // start the next day. Check its snapshot, even if its template changed.
    blockFor(shift: Assignment) {
      if (wholeBand) return restrictionDescription(wholeBand);
      const span = {
        from:
          (day + shift.coverage_start_offset_snapshot) * DAY +
          clockMinutes(shift.shift_start_snapshot),
        to:
          (day + shift.coverage_end_offset_snapshot) * DAY +
          clockMinutes(shift.shift_end_snapshot),
      };
      const hit = blocks.find((b) => overlaps(span, b.span));
      return hit ? restrictionDescription(hit.record) : "";
    },
    profileBlocked,
    own,
    /** Removing `own` also changes other cells. */
    wide: own !== exact,
    blockedBy: nameList.format(
      wholeBand
        ? [restrictionDescription(wholeBand)]
        : [
            ...hits.map((b) => restrictionDescription(b.record)),
            ...(!profileBlocked && shifts.some((s) => !s.eligible)
              ? ["Does not work nights"]
              : []),
          ],
    ),
  } as const;
}

/** The grid and the capacity warning must count the same open cells. */
export function restrictionWeek(
  active: readonly EmployeeRestriction[],
  templates: readonly ShiftTemplate[],
  data: EmployeeData,
) {
  const blocks = active.flatMap((record) =>
    record.weekday && record.start_time && record.end_time
      ? {
          record,
          span: weekSpan(
            mondayFirst.indexOf(record.weekday),
            record.start_time,
            isWholeDayBlock(record.start_time, record.end_time)
              ? "2400"
              : record.end_time,
          ),
        }
      : [],
  );
  const bands = effectiveBands(templates);
  let openSlotCount = 0;
  const days = new Set<Weekday>();
  const grid = new Map<
    TimeOfDay,
    Map<Weekday, ReturnType<typeof matrixCell>>
  >();
  for (const band of bands) {
    const shifts = templates
      .filter((t) => t.time_of_day === band.id)
      .map((template) => ({
        template,
        eligible: canWorkShiftType(data, band.id, template.is_night_shift),
      }));
    const profileBlocked = shifts.length
      ? !shifts.some((s) => s.eligible)
      : !data[worksField[band.id]];
    const cells = new Map<Weekday, ReturnType<typeof matrixCell>>();
    grid.set(band.id, cells);
    for (const weekday of mondayFirst) {
      const cell = matrixCell(
        active,
        shifts,
        blocks,
        weekday,
        band,
        profileBlocked,
      );
      cells.set(weekday, cell);
      const weekend = weekday === "saturday" || weekday === "sunday";
      if (
        profileBlocked ||
        (weekend && !data.can_work_weekends) ||
        (!weekend && !data.can_work_weekdays)
      )
        continue;
      if (cell.state !== "blocked") {
        days.add(weekday);
        openSlotCount++;
      }
    }
  }
  return {
    bands,
    openDayCount: days.size,
    openSlotCount,
    cell: (day: Weekday, band: Band) => grid.get(band.id)!.get(day)!,
  };
}
export type RestrictionWeek = ReturnType<typeof restrictionWeek>;
