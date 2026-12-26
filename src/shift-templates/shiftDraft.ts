import type { TimeOfDay } from "../lib/employees";
import { groupBy } from "../lib/grouping";
import {
  localTimeMinutes,
  minutesClock,
  parseLocalTime,
} from "../lib/localTime";
import { accumulateCoverage, addShiftToCycle } from "../lib/shiftTime";
import {
  numberSharedLabels,
  type ShiftTemplate,
  type ShiftTemplateData,
} from "../lib/shiftTemplates";
import { staffNameKey } from "../lib/staffLabels";

export interface ShiftTimes {
  readonly start_time: string;
  readonly end_time: string;
}
/** Minutes from the first midnight of the axis. An end after 1440 is on the
 * next day. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

const DAY = 1440;
const HOUR = 60;
const clock = (minute: number) => minutesClock(minute).replace(":", "");
/** The quarter-hour marks shared by the buttons and drag handles. */
const STEP_MINUTES = 15;
/** The axis runs an hour past 0700 on both sides, so shifts that overlap at
 * the change of day stay whole. */
const AXIS: Span = { start: 6 * HOUR, end: 32 * HOUR };

export const timesText = ({ start_time, end_time }: ShiftTimes) =>
  `${start_time}–${end_time}`;

/** Where a shift sits on the axis, or null while its times can't be used. */
export function shiftSpan(times: ShiftTimes): Span | null {
  const from = parseLocalTime(times.start_time);
  const to = parseLocalTime(times.end_time);
  if (!from.ok || !to.ok) return null;
  const start = localTimeMinutes(from.value);
  const length = (localTimeMinutes(to.value) - start + DAY) % DAY;
  if (length === 0) return null;
  // A start before 0600 fits before the axis or a day later, at its end.
  const before = AXIS.start - start;
  const after = start + DAY + length - AXIS.end;
  const shift = before > 0 && Math.max(0, after) < before ? DAY : 0;
  return { start: start + shift, end: start + shift + length };
}

/** The usual axis, made longer by whole hours when a shift needs it. */
export function axisFor(spans: readonly (Span | null)[]): Span {
  let { start, end } = AXIS;
  for (const span of spans) {
    if (!span) continue;
    start = Math.min(start, Math.floor(span.start / HOUR) * HOUR);
    end = Math.max(end, Math.ceil(span.end / HOUR) * HOUR);
  }
  return { start, end };
}

export const axisPercent = (minute: number, axis: Span) =>
  ((minute - axis.start) / (axis.end - axis.start)) * 100;

export const crossesMidnight = (times: ShiftTimes) =>
  times.end_time < times.start_time;

function spanTimes(start: number, end: number): ShiftTimes | null {
  if (end <= start || end - start >= DAY) return null;
  return { start_time: clock(start), end_time: clock(end) };
}

/** The first press can move less than 15 minutes to reach a quarter hour. */
export function shiftStep(
  span: Span,
  end: keyof ShiftTimes,
  direction: 1 | -1,
) {
  const minute = end === "start_time" ? span.start : span.end;
  const next =
    direction > 0
      ? (Math.floor(minute / STEP_MINUTES) + 1) * STEP_MINUTES
      : (Math.ceil(minute / STEP_MINUTES) - 1) * STEP_MINUTES;
  return {
    minutes: Math.abs(next - minute),
    times:
      end === "start_time"
        ? spanTimes(next, span.end)
        : spanTimes(span.start, next),
  };
}

/** Keep the pointer's initial offset from the handle. As with the step
 * buttons, a shift may be shorter than an hour but must be under a day. */
export function dragTimes(
  span: Span,
  mode: keyof ShiftTimes | "move",
  delta: number,
) {
  const snap = (minute: number) =>
    Math.round(minute / STEP_MINUTES) * STEP_MINUTES;
  const start =
    mode === "move"
      ? span.start + snap(delta)
      : mode === "start_time"
        ? snap(span.start + delta)
        : span.start;
  const end =
    mode === "move"
      ? span.end + snap(delta)
      : mode === "end_time"
        ? snap(span.end + delta)
        : span.end;
  return spanTimes(start, end);
}

/** Matches "0900–1730", "09:00-17:30" and the like in a shift's name. */
function clockPattern({ start_time, end_time }: ShiftTimes) {
  const time = (text: string) => `${text.slice(0, 2)}:?${text.slice(2)}`;
  return `(?<!\\d)${time(start_time)}(\\s*[-–—]\\s*)${time(end_time)}(?!\\d)`;
}

/** Keep the clock separate on the timeline and dial. */
export function shiftNames(
  shift: ShiftTimes & Pick<ShiftTemplateData, "name" | "display_label">,
) {
  const name = shift.name
    .replace(new RegExp(`\\(?${clockPattern(shift)}\\)?`), " ")
    .replace(/\s+/g, " ")
    .trim();
  const full = name || shift.name.trim();
  return { title: shift.display_label?.trim() || full, full };
}

/** A saved title can itself look like a qualified name or a numbered copy.
 * Reserve unique titles first. Numbers stay with the same records on a drag. */
export function shiftTitles(
  rows: readonly (Pick<ShiftTemplate, "id" | "created_at"> &
    ReturnType<typeof shiftNames>)[],
) {
  const labels = new Map<string, string>();
  const fixed = new Set<string>();
  for (const [key, group] of groupBy(rows, (row) => staffNameKey(row.title))) {
    for (const { id, title, full } of group) {
      if (group.length === 1) fixed.add(id);
      const detail = group.length > 1 && full && staffNameKey(full) !== key;
      labels.set(id, detail ? `${title} · ${full}` : title);
    }
  }
  return numberSharedLabels(rows, labels, fixed);
}

/** Many names carry the shift's times. They follow the times, so a name never
 * says something else than the clock. */
export function renameForTimes(name: string, from: ShiftTimes, to: ShiftTimes) {
  return name.replace(new RegExp(clockPattern(from)), (text, dash: string) => {
    const write = (time: string) =>
      text.includes(":") ? `${time.slice(0, 2)}:${time.slice(2)}` : time;
    return write(to.start_time) + dash + write(to.end_time);
  });
}

/** A first guess for a new shift, from the middle of its hours. */
export function guessTimeOfDay(times: ShiftTimes): TimeOfDay {
  const span = shiftSpan(times);
  if (!span) return "day";
  const middle = ((span.start + span.end) / 2) % DAY;
  if (middle >= 6 * HOUR && middle < 16 * HOUR) return "day";
  return middle >= 16 * HOUR && middle < 22.5 * HOUR ? "evening" : "night";
}

/** Count active shifts once per minute, including carry-in over midnight. */
export function dayCoverage(shifts: readonly ShiftTimes[]) {
  const running = new Int32Array(DAY);
  for (const shift of shifts) {
    const span = shiftSpan(shift);
    if (span) addShiftToCycle(running, span.start, span.end, 1);
  }
  accumulateCoverage(running);
  let overlap = 0;
  for (const count of running) if (count > 1) overlap++;
  const from = running.findIndex((n) => n > 0);
  if (from < 0) return { gaps: [], overlap };
  // Starting inside a shift keeps a gap over midnight in one piece.
  const gaps: string[] = [];
  let gap: number | null = null;
  for (let step = 0; step <= DAY; step++) {
    const open = !running[(from + step) % DAY];
    if (open) gap ??= from + step;
    else if (gap !== null) {
      gaps.push(`${clock(gap)}–${clock(from + step)}`);
      gap = null;
    }
  }
  return { gaps, overlap };
}
