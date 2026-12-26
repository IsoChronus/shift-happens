import { appendToGroup } from "../lib/grouping";
import { isOpen, positionCode, positionLabel } from "../lib/board";
import { localDateOrdinal, parseLocalDate, windowDate } from "../lib/localDate";
import { wallClockMinutes } from "../lib/localDateTime";
import { clockWithDay as clock } from "../lib/localTime";
import { shiftEvents } from "../lib/shiftTime";
import type { Assignment } from "../lib/schedules";

const HOUR = 60;
const DAY = 24 * HOUR;
const MORNING = 7 * HOUR;

/** Minutes count from midnight on the day the shift to cover belongs to. */
interface Span {
  readonly start: number;
  readonly end: number;
}

export interface GapBar extends Span {
  readonly shift: Assignment;
  /** Belongs to the schedule day before or after this one. */
  readonly carried: boolean;
  /** Nobody works it: it is open, or its person is the one who is out. */
  readonly empty: boolean;
}

export interface GapLane {
  readonly key: string;
  readonly label: string;
  readonly bars: readonly GapBar[];
}

export interface GapStep extends Span {
  readonly working: number;
  /** One when the shift to cover would add someone here. */
  readonly missing: number;
  /** Their name, but only when one person is alone. */
  readonly alone: string | null;
}

export interface DayGap {
  readonly axis: Span;
  readonly target: Span;
  readonly assigned: boolean;
  /** Another shift the replacement is working at the same time, if any. */
  readonly overlap: Assignment | null;
  readonly lanes: readonly GapLane[];
  readonly steps: readonly GapStep[];
  /** The hours of the shift with the fewest people. Empty once assigned. */
  readonly thin: readonly (Span & { readonly working: number })[];
  /** Other shifts of the day that still need someone. */
  readonly otherOpen: readonly Assignment[];
  /** Shifts left out because their stored times cannot be read. */
  readonly unreadable: number;
}

const overlaps = (a: Span, b: Span) => a.start < b.end && a.end > b.start;

/**
 * The day around a shift that lost its person. `out` identifies shifts of that
 * person that nobody works, and `assignments` reaches at least one day further
 * on both sides, because a night runs into the next morning. Null when the
 * times of the shift itself cannot be read.
 */
export function dayGap(
  target: Assignment,
  out: (shift: Assignment) => boolean,
  assignments: readonly Assignment[],
  nameOf: (shift: Assignment) => string,
): DayGap | null {
  const date = parseLocalDate(target.schedule_date);
  if (!date.ok) return null;
  const origin = localDateOrdinal(date.value) * DAY;
  const yesterday = windowDate(target.schedule_date, -1);
  const tomorrow = windowDate(target.schedule_date, 1);

  let unreadable = 0;
  const own: GapBar[] = [];
  const near: GapBar[] = [];
  for (const shift of assignments) {
    const { schedule_date: day } = shift;
    if (day < yesterday || day > tomorrow) continue;
    const from = wallClockMinutes(shift.actual_start_datetime);
    const to = wallClockMinutes(shift.actual_end_datetime);
    const carried = day !== target.schedule_date;
    if (from === null || to === null || to <= from) {
      unreadable++;
      continue;
    }
    (carried ? near : own).push({
      shift,
      start: from - origin,
      end: to - origin,
      carried,
      empty: isOpen(shift) || out(shift),
    });
  }
  const wanted = own.find((bar) => bar.shift.id === target.id);
  if (!wanted) return null;

  let first = MORNING;
  let last = MORNING + DAY;
  for (const bar of own) {
    first = Math.min(first, bar.start);
    last = Math.max(last, bar.end);
  }
  // Keep the margin within the day. Earlier minutes could need shifts
  // belonging to two schedule days before this one.
  const axis: Span = {
    start: Math.max(0, Math.floor((first - 15) / HOUR) * HOUR),
    end: Math.ceil(last / HOUR) * HOUR,
  };
  const inside = near.filter((bar) => overlaps(bar, axis));

  own.sort(
    (a, b) =>
      a.start - b.start ||
      a.end - b.end ||
      positionLabel(a.shift).localeCompare(positionLabel(b.shift)) ||
      a.shift.coverage_slot_index_snapshot -
        b.shift.coverage_slot_index_snapshot,
  );
  const lanes: { key: string; label: string; bars: GapBar[] }[] = [];
  // Neighboring reads can qualify the same code differently. Keep distinct
  // positions and renamed captures out of one another's labeled lanes.
  const byPosition = new Map<string, typeof lanes>();
  const laneKey = (shift: Assignment) =>
    JSON.stringify([
      shift.shift_position_id,
      shift.position_name_snapshot,
      positionCode(shift),
    ]);
  function addLane(bar: GapBar) {
    const label = positionLabel(bar.shift);
    const lane = { key: bar.shift.id, label, bars: [bar] };
    lanes.push(lane);
    appendToGroup(byPosition, laneKey(bar.shift), lane);
  }
  own.forEach(addLane);
  // Last night's M belongs beside tonight's M. One without such a place gets
  // its own lane only when it says something about the shift to cover. The
  // next morning's shifts are counted but not drawn, unless they meet it too.
  for (const bar of inside) {
    if (bar.start >= axis.start && !overlaps(bar, wanted)) continue;
    const lane = byPosition
      .get(laneKey(bar.shift))
      ?.find((l) => !l.bars.some((other) => overlaps(other, bar)));
    if (lane) lane.bars.push(bar);
    else if (overlaps(bar, wanted) && !bar.empty) addLane(bar);
  }
  for (const lane of lanes) lane.bars.sort((a, b) => a.start - b.start);

  const assigned = !wanted.empty;
  let overlap: Assignment | null = null;
  // Count active shifts by person so a double contributes one worker until
  // both shifts end. Include the target even when nobody can cover it.
  const events = shiftEvents<GapBar>(
    axis.start,
    axis.end,
    wanted.start,
    wanted.end,
  );
  for (const group of [own, inside])
    for (const bar of group) {
      if (bar.empty) continue;
      if (
        assigned &&
        !overlap &&
        bar !== wanted &&
        bar.shift.assigned_employee_id === target.assigned_employee_id &&
        overlaps(bar, wanted)
      )
        overlap = bar.shift;
      events.add(
        Math.max(axis.start, bar.start),
        Math.min(axis.end, bar.end),
        bar,
      );
    }
  const people = new Map<string, Set<GapBar>>();
  function update(bar: GapBar, add: boolean) {
    const id = bar.shift.assigned_employee_id;
    if (!id) return;
    const active = people.get(id) ?? new Set<GapBar>();
    if (add) active.add(bar);
    else active.delete(bar);
    if (active.size) people.set(id, active);
    else people.delete(id);
  }
  const steps: GapStep[] = [];
  events.segments(update, (start, end) => {
    const span = { start, end };
    const [only] = people.size === 1 ? people.values() : [];
    const alone = only ? nameOf(only.values().next().value!.shift) : null;
    const missing = !assigned && overlaps(wanted, span) ? 1 : 0;
    const before = steps.at(-1);
    if (
      before &&
      before.working === people.size &&
      before.missing === missing &&
      before.alone === alone
    )
      steps[steps.length - 1] = { ...before, end: span.end };
    else steps.push({ ...span, working: people.size, missing, alone });
  });

  const short = steps.filter((step) => step.missing);
  const fewest = Math.min(...short.map((step) => step.working));
  const thin: (Span & { working: number })[] = [];
  for (const { start, end, working: count } of short) {
    if (count !== fewest) continue;
    const before = thin.at(-1);
    if (before?.end === start) thin[thin.length - 1] = { ...before, end };
    else thin.push({ start, end, working: count });
  }

  return {
    axis,
    target: { start: wanted.start, end: wanted.end },
    assigned,
    overlap,
    lanes,
    steps,
    thin,
    otherOpen: own
      .filter((bar) => bar.empty && bar !== wanted)
      .map((bar) => bar.shift),
    unreadable,
  };
}

/** Labels every two hours counted from 0700. Every other one can be dropped. */
export function gapTicks({
  start,
  end,
}: Span): readonly { readonly minute: number; readonly major: boolean }[] {
  const ticks = [];
  for (
    let minute = MORNING - Math.floor((MORNING - start) / 120) * 120;
    minute <= end;
    minute += 120
  )
    ticks.push({ minute, major: (minute - MORNING) % 240 === 0 });
  return ticks;
}

const during = ({ start, end }: Span) =>
  `from ${clock(start)} to ${clock(end)}`;

function joined(parts: readonly string[]) {
  return parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** What happens to the people who are there if nobody takes the shift. */
export function withoutCover({ steps }: DayGap): string {
  const short = steps.filter((step) => step.missing);
  const nobody = short.filter((step) => step.working === 0);
  const alone = short.filter((step) => step.alone !== null);
  if (!nobody.length && !alone.length) {
    const fewest = Math.min(...short.map((step) => step.working));
    return `Even without cover, at least ${fewest} people are working the whole time.`;
  }
  const sentences: string[] = [];
  if (nobody.length)
    sentences.push(`nobody is working ${joined(nobody.map(during))}.`);
  if (alone.length > 2) {
    const hours = alone.reduce((sum, s) => sum + s.end - s.start, 0) / HOUR;
    sentences.push(
      `one person is alone for ${Number(hours.toFixed(1))} h of the shift.`,
    );
  } else if (alone.length) {
    const [first, second] = alone;
    const whoNext = second?.alone === first!.alone ? "" : `${second?.alone} `;
    const next = second ? ` and ${whoNext}${during(second)}` : "";
    sentences.push(`${first!.alone} works alone ${during(first!)}${next}.`);
  }
  const [first, second] = sentences;
  if (!second) return `Without cover, ${first}`;
  return `Without cover, ${first} ${second[0]!.toUpperCase()}${second.slice(1)}`;
}
