import {
  assignmentsInRange,
  isOpen,
  positionLabel,
  positionTitle,
} from "../lib/board";
import type { TimeOfDay } from "../lib/employees";
import type { Assignment } from "../lib/schedules";
import { timeOfDayOf } from "../lib/timeOfDay";
import type { AssignmentIssue } from "../lib/validation";

interface PeriodCoverage {
  total: number;
  filled: number;
  errors: number;
}

export interface DayCoverage {
  total: number;
  filled: number;
  open: number;
  holiday: string | null;
  firstOpen: Assignment | null;
  errors: number;
  warnings: number;
  firstError: Assignment | null;
  firstWarning: Assignment | null;
  periods: Record<TimeOfDay, PeriodCoverage>;
  /** Tooltip for the day's Shifts filled button. */
  shortfallHint: string | null;
}

// Compute from the unfiltered roster so row filters never hide coverage gaps.
export function boardCoverage(
  assignments: readonly Assignment[],
  visibleDateStrings: readonly string[],
  issueDetails: ReadonlyMap<string, AssignmentIssue> | undefined,
) {
  const map = new Map<string, DayCoverage>();
  const openRolesByDay = new Map<
    string,
    Map<string, { count: number; title: string }>
  >();
  for (const d of visibleDateStrings) {
    map.set(d, {
      total: 0,
      filled: 0,
      open: 0,
      holiday: null,
      firstOpen: null,
      errors: 0,
      warnings: 0,
      firstError: null,
      firstWarning: null,
      periods: {
        day: { total: 0, filled: 0, errors: 0 },
        evening: { total: 0, filled: 0, errors: 0 },
        night: { total: 0, filled: 0, errors: 0 },
      },
      shortfallHint: null,
    });
  }
  for (const a of assignmentsInRange(
    assignments,
    visibleDateStrings[0],
    visibleDateStrings.at(-1),
  )) {
    const bucket = map.get(a.schedule_date);
    if (!bucket) continue;
    bucket.holiday ??= a.holiday_name_snapshot;
    bucket.total += 1;
    const period = bucket.periods[timeOfDayOf(a)];
    period.total += 1;

    const severity = issueDetails?.get(a.id)?.severity;
    if (severity === "error") {
      bucket.errors++;
      period.errors++;
      bucket.firstError ??= a;
    }
    if (severity === "warning") {
      bucket.warnings++;
      bucket.firstWarning ??= a;
    }
    if (isOpen(a)) {
      bucket.open += 1;
      bucket.firstOpen ??= a;
      let roles = openRolesByDay.get(a.schedule_date);
      if (!roles) {
        roles = new Map();
        openRolesByDay.set(a.schedule_date, roles);
      }
      const label = positionLabel(a);
      const role = roles.get(label);
      if (role) role.count++;
      else roles.set(label, { count: 1, title: positionTitle(a) });
    } else {
      bucket.filled += 1;
      period.filled += 1;
    }
  }
  for (const [date, bucket] of map) {
    const parts: string[] = [];
    if (bucket.errors > 0) {
      parts.push(`${bucket.errors} blocker${bucket.errors === 1 ? "" : "s"}`);
    }
    if (bucket.open > 0) {
      const roles = openRolesByDay.get(date)!;
      let mostOpen;
      for (const role of roles.values()) {
        if (!mostOpen || role.count > mostOpen.count) mostOpen = role;
      }
      if (mostOpen) {
        const others = roles.size - 1;
        parts.push(
          roles.size === 1
            ? `−${bucket.open} ${mostOpen.title}`
            : `−${bucket.open} open (${mostOpen.title} & ${others} other ${others === 1 ? "role" : "roles"})`,
        );
      }
    }
    if (parts.length) bucket.shortfallHint = parts.join(", ");
  }
  return map;
}
