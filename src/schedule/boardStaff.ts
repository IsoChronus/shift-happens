import { employmentLabels, type Employee } from "../lib/employees";
import { formatHours, hoursText } from "../lib/duration";
import type { StaffWindowMetrics } from "../lib/schedulingPolicy";

/** The line under or beside a person's name. */
export interface StaffLine {
  readonly text: string;
  /** What needs a look, in bold amber. */
  readonly alert?: string;
  readonly detail?: string;
}

/** Paid hours against the person's minimum for the days in view. */
export function staffHoursLine(
  employee: Employee | undefined,
  now: StaffWindowMetrics | undefined,
  /** The hours if a proposed move is saved. */
  proposed: StaffWindowMetrics | undefined,
): StaffLine {
  if (!now) return { text: "" };
  const paid = now.visiblePaidMinutes;
  let transitionText: string | null = null;
  // An equal-hours trade can move hours from one workweek into another.
  if (proposed) {
    const added =
      proposed.workweekOvertimeMinutes - now.workweekOvertimeMinutes;
    const changed = proposed.visiblePaidMinutes !== paid;
    const text = changed
      ? `${hoursText(paid)} → ${formatHours(proposed.visiblePaidMinutes)}`
      : formatHours(paid);
    if (added > 0)
      return { text, alert: `adds ${formatHours(added)} overtime` };
    if (changed) transitionText = text;
  }
  const active = proposed ?? now;
  const { targetMinutes: target, shortfallMinutes, overtimeMinutes } = active;
  if (shortfallMinutes > 0) {
    const alert = `${formatHours(shortfallMinutes)} short`;
    const period =
      employee?.minimum_period === "two_week"
        ? "two-week periods"
        : "workweeks";
    const overtime = overtimeMinutes
      ? ` · ${formatHours(overtimeMinutes)} overtime`
      : "";
    const text = transitionText ?? formatHours(active.visiblePaidMinutes);
    return {
      text,
      alert,
      detail: `${text} · ${alert} across complete ${period} before time off${overtime}`,
    };
  }
  const text =
    transitionText ??
    (target === null && employee?.employment_type === "prn"
      ? `${employmentLabels.prn} · ${formatHours(paid)}`
      : target
        ? `${hoursText(paid)} of ${formatHours(target)}`
        : formatHours(paid));
  if (overtimeMinutes > 0)
    return { text, alert: `${formatHours(overtimeMinutes)} overtime` };
  return { text };
}

/** "Full time, nights". */
export function staffKindLine(employee: Employee | undefined): string {
  if (!employee) return "No longer on staff";
  const kind = employmentLabels[employee.employment_type].replace("-", " ");
  return employee.preferred_time_of_day === "night" ? `${kind}, nights` : kind;
}
