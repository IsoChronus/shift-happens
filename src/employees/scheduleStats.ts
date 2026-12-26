/** One person's part of one schedule, counted from its shifts. */
import type { TimeOfDay } from "../lib/employees";
import { localWeekday, parseLocalDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import { longestRun, nightsAndWeekends } from "../lib/schedulingPolicy";

/** Shifts on each weekday, Sunday first, for each time of day. */
export function usualWeek(shifts: readonly Assignment[]) {
  const days = () => Array.from({ length: 7 }, (): Assignment[] => []);
  const byDay: Record<TimeOfDay, Assignment[][]> = {
    day: days(),
    evening: days(),
    night: days(),
  };
  for (const shift of shifts) {
    const date = parseLocalDate(shift.schedule_date);
    if (!date.ok) continue;
    // The restriction grid uses the category. The independent night flag
    // still counts toward night totals and night capability.
    const row = byDay[shift.shift_category_snapshot];
    row[localWeekday(date.value)]!.push(shift);
  }
  return byDay;
}

export function scheduleStats(shifts: readonly Assignment[]) {
  return {
    shifts: shifts.length,
    ...nightsAndWeekends(shifts),
    longestRun: longestRun(new Set(shifts.map((shift) => shift.schedule_date))),
  };
}

export type ScheduleStats = ReturnType<typeof scheduleStats>;
