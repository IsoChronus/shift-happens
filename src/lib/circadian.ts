import { hoursText } from "./duration";
import { wallClockMinutes } from "./localDateTime";
import { longestRun } from "./schedulingPolicy";
import { timeOfDayCode, timeOfDayCodeTitle, timeOfDayOf } from "./timeOfDay";
import type { Assignment } from "./schedules";

export interface ShiftBridge {
  readonly severity: "quick" | "whiplash";
  readonly label: string;
  readonly suffix: " turn" | " flip" | "";
  readonly detail: string;
}

export interface StaffCircadianProfile {
  /** 0 (severely strained) to 100 (well rested) */
  readonly recoveryScore: number;
  readonly through: string;
  readonly level: "steady" | "watch" | "strained";
  readonly quickTurnarounds: number;
  readonly circadianFlips: number;
  readonly consecutiveNightsMax: number;
  readonly woclShifts: number;
  /** Only visible turnaround and transition labels, by incoming shift ID. */
  readonly bridgesByShift: ReadonlyMap<string, ShiftBridge>;
}

/** The window of circadian low runs from 0200 to 0600 each civil day. */
function touchesWocl(startMin: number, endMin: number): boolean {
  const dayStart = Math.floor(startMin / 1440) * 1440;
  for (let d = dayStart; d <= endMin; d += 1440) {
    const woclStart = d + 120; // 02:00
    const woclEnd = d + 360; // 06:00
    if (startMin < woclEnd && endMin > woclStart) return true;
  }
  return false;
}

/**
 * Evaluates inter-shift recovery bridges, circadian flips (Day <-> Night),
 * WOCL exposure, and a 0-100 Recovery Battery score for one staff member.
 */
export function evaluateStaffCircadian(
  shifts: readonly Assignment[],
  minRestMinutes: number,
  scoreStart: string,
  through: string,
): StaffCircadianProfile {
  const ordered = [];
  for (const row of shifts) {
    if (row.open_shift) continue;
    const start = wallClockMinutes(row.actual_start_datetime);
    const end = wallClockMinutes(row.actual_end_datetime);
    if (start === null || end === null || end <= start) continue;
    ordered.push({ row, start, end, tod: timeOfDayOf(row) });
  }
  ordered.sort((a, b) => a.start - b.start || b.end - a.end);

  const bridgesByShift = new Map<string, ShiftBridge>();
  let quickTurnarounds = 0;
  let circadianFlips = 0;
  let restPenalty = 0;
  let woclShifts = 0;
  const nights = new Set<string>();
  let latest: (typeof ordered)[number] | undefined;

  // Keep labels on every visible shift. Only incoming shifts in the score
  // window contribute to the totals, including rest from a preceding shift.
  for (const cur of ordered) {
    const date = cur.row.schedule_date;
    const scored = date >= scoreStart && date <= through;
    if (scored) {
      if (touchesWocl(cur.start, cur.end)) woclShifts++;
      if (cur.row.shift_night_snapshot) nights.add(date);
    }
    const prev = latest;
    if (!prev || cur.end > prev.end) latest = cur;
    // Overlaps form one stretch. A contained shift cannot start a rest.
    if (!prev || cur.start < prev.end) continue;
    const restMinutes = cur.start - prev.end;
    // Only connect adjacent shifts within 48 hours.
    if (restMinutes > 48 * 60) continue;

    const isFlip =
      (prev.tod === "day" && cur.tod === "night") ||
      (prev.tod === "night" && cur.tod === "day");
    const isQuick = restMinutes < minRestMinutes;
    if (!isFlip && !isQuick) continue;
    const shortFlip = isFlip && restMinutes < 24 * 60;
    if (scored) {
      // A short turnaround can also be a flip. Report both, but retain
      // the single penalty for the label shown on the incoming shift.
      if (isQuick) quickTurnarounds++;
      if (isFlip) circadianFlips++;
      if (isQuick && !shortFlip) restPenalty += 22;
      else if (isFlip) restPenalty += 18;
    }

    const hours = hoursText(restMinutes);
    const flip = isFlip
      ? `${timeOfDayCode[prev.tod]}→${timeOfDayCode[cur.tod]}`
      : "";
    const transition = isFlip
      ? `${timeOfDayCodeTitle[prev.tod]} → ${timeOfDayCodeTitle[cur.tod]} · `
      : "";
    bridgesByShift.set(cur.row.id, {
      severity: shortFlip ? "whiplash" : "quick",
      label: isQuick && !shortFlip ? `${hours}h` : flip,
      suffix: shortFlip ? " flip" : isQuick ? " turn" : "",
      detail: `${transition}${hours} h since the previous shift`,
    });
  }

  const consecutiveNightsMax = longestRun(nights);
  const penalty =
    restPenalty +
    Math.max(0, consecutiveNightsMax - 2) * 14 +
    Math.max(0, woclShifts - 3) * 4;
  const recoveryScore = Math.max(12, Math.min(100, 100 - penalty));
  const level =
    recoveryScore < 55 ? "strained" : recoveryScore < 80 ? "watch" : "steady";

  return {
    recoveryScore,
    through,
    level,
    quickTurnarounds,
    circadianFlips,
    consecutiveNightsMax,
    woclShifts,
    bridgesByShift,
  };
}
