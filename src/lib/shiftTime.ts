import { localValueError, type LocalValueResult } from "./localValueResult";
import { localTimeMinutes, parseLocalTime } from "./localTime";

export interface ShiftTimeCalculation {
  readonly elapsed_minutes: number;
  readonly unpaid_lunch_minutes: number;
  readonly paid_minutes: number;
  readonly overnight: boolean;
}

/** Shifts at least this long include an unpaid lunch. */
export const LUNCH_THRESHOLD_MINUTES = 480;
/** The unpaid lunch deducted from those shifts. */
export const UNPAID_LUNCH_MINUTES = 30;

/** Immediate usability preview. Rust remains authoritative for previews and writes. */
export function previewShiftTime(
  start: string,
  end: string,
): LocalValueResult<ShiftTimeCalculation> {
  const a = parseLocalTime(start);
  if (!a.ok) return a;
  const b = parseLocalTime(end);
  if (!b.ok) return b;
  const difference = localTimeMinutes(b.value) - localTimeMinutes(a.value);
  if (difference === 0)
    return localValueError(
      "invalid_interval",
      "Start and end times must be different.",
    );
  const overnight = difference < 0;
  const elapsed_minutes = difference + (overnight ? 1440 : 0);
  const unpaid_lunch_minutes =
    elapsed_minutes >= LUNCH_THRESHOLD_MINUTES ? UNPAID_LUNCH_MINUTES : 0;
  return {
    ok: true,
    value: {
      elapsed_minutes,
      unpaid_lunch_minutes,
      paid_minutes: elapsed_minutes - unpaid_lunch_minutes,
      overnight,
    },
  };
}

function compactClockDigits(time: string): string {
  return time.replace(":", "").trim();
}

/** True when a shift name already includes its start and end clock (e.g. "Day 0645-1515" or "Day 06:45–15:15"). */
export function shiftNameHasClock(
  name: string,
  start: string,
  end: string,
): boolean {
  const sCompact = compactClockDigits(start);
  const eCompact = compactClockDigits(end);
  if (!sCompact || !eCompact) return false;
  const normalized = name.replace(/[:\s]/g, "").replace(/[–—]/g, "-");
  return normalized.includes(`${sCompact}-${eCompact}`);
}

/** Appends start–end clock only when the shift name does not already embed those hours. */
export function formatShiftWithClock(
  name: string,
  start: string,
  end: string,
): string {
  return shiftNameHasClock(name, start, end)
    ? name
    : `${name} (${start}–${end})`;
}

/** Record a half-open shift in a repeating day or week. Accumulate once
 * after adding every shift, so cost is independent of their lengths. */
export function addShiftToCycle(
  changes: Int32Array,
  first: number,
  until: number,
  count: number,
) {
  if (until <= first) return;
  if (until - first >= changes.length) {
    changes[0]! += count;
    return;
  }
  const start = first % changes.length;
  const end = until % changes.length;
  changes[start]! += count;
  changes[end]! -= count;
  if (end < start) changes[0]! += count;
}

export function accumulateCoverage(changes: Int32Array) {
  for (let i = 1; i < changes.length; i++) changes[i]! += changes[i - 1]!;
}

/** Apply endings before starts at the same minute for half-open shifts. */
export function shiftEvents<T>(...cuts: number[]) {
  const changes = new Map<number, { add: T[]; remove: T[] }>();
  function at(minute: number) {
    const entry = changes.get(minute) ?? { add: [], remove: [] };
    changes.set(minute, entry);
    return entry;
  }
  cuts.forEach(at);
  return {
    add(start: number, end: number, shift: T) {
      at(start).add.push(shift);
      at(end).remove.push(shift);
    },
    segments(
      update: (shift: T, add: boolean) => void,
      visit: (start: number, end: number) => void,
    ) {
      const bounds = [...changes.keys()].sort((a, b) => a - b);
      for (let i = 1; i < bounds.length; i++) {
        const start = bounds[i - 1]!;
        const change = changes.get(start)!;
        for (const shift of change.remove) update(shift, false);
        for (const shift of change.add) update(shift, true);
        visit(start, bounds[i]!);
      }
    },
  };
}
