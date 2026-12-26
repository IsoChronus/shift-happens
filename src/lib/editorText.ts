import { rangeWithYear } from "./calendar";
import { formatHours } from "./duration";
import { inclusiveEnd } from "./localDate";
import type { Finding } from "./scheduleEditor";
import { capitalize } from "./text";

// Plain-language text for assignment-editor findings (candidate blockers and
// warnings). Validation and finalization findings carry their own messages.
export const editorFindingLabels: Readonly<Record<string, string>> = {
  approved_pto_conflict: "Overlaps approved time off",
  availability_hard_conflict: "Marked unavailable or blocked during this shift",
  explicit_availability_missing:
    "Entered availability doesn't cover the full shift",
  employee_restriction: "Blocked by a staff restriction",
  shift_template_restriction: "Can't work this shift",
  position_restriction: "Can't work this position",
  day_capability_missing: "Not set up to work day shifts",
  evening_capability_missing: "Not set up to work evening shifts",
  night_capability_missing: "Not set up to work night shifts",
  ortho_or_capability_missing: "Not trained for this specialty position",
  weekend_capability_missing: "Not set up to work weekends",
  holiday_capability_missing: "Not set up to work holidays",
  maximum_paid_minutes_exceeded: "Exceeds maximum paid hours",
  candidate_eligibility_data_incomplete: "Some eligibility data is missing",
  employee_ineligible: "Person is inactive, archived, or missing",
  assignment_locked: "This shift is locked",
  requested_pto_overlap: "Overlaps requested PTO",
  preferred_availability_not_met: "Outside preferred availability",
  preferred_time_mismatch: "Different from preferred time of day",
  multiple_shifts_same_day: "Already working another shift this day",
  employee_assignment_overlap:
    "Overlaps another of this person’s shifts (for example, a double shift)",
  max_consecutive_workdays: "Exceeds consecutive workday limit",
  projected_overtime: "Weekly hours exceed the overtime threshold",
  weekend_off_rotation: "Outside this person’s weekend rotation",
  holiday_group_mismatch: "Not in the holiday group working this holiday",
  weekday_availability_missing:
    "Not set up for weekdays, and their availability doesn't cover the full shift",
  source_employee_minimum_shortfall_worsened:
    "Removing this shift leaves the previous person further short of their minimum",
  source_employee_maximum_exceeded:
    "Removing this shift stops time-sharing with another shift and exceeds the previous person’s maximum",
  source_employee_overtime_increased:
    "Removing this shift stops time-sharing with another shift and increases the previous person’s overtime",
  employee_minimum_shortfall_worsened:
    "Sharing time with another shift leaves this person below their minimum",
  incomplete_data: "Some rule data is missing",
};

/** A finding's label; an unmapped code still reads as words, not an identifier. */
export function editorFindingLabel(code: string): string {
  return editorFindingLabels[code] || capitalize(code.replaceAll("_", " "));
}

export const isOutgoingWarning = (code: string) =>
  code.startsWith("source_employee_");

/** Describe one change in paid time once, keeping both limits. The full
 * confirmation still lists and acknowledges each finding separately. */
export function groupPayWarnings(warnings: readonly Finding[]) {
  const overtime = new Map<Finding, number>();
  const paired = new Set<Finding>();
  for (const warning of warnings) {
    if (warning.code !== "source_employee_overtime_increased") continue;
    const {
      employee_id,
      period_start,
      period_end_exclusive,
      after_paid_minutes: after,
      threshold_minutes: threshold,
    } = warning.context;
    if (typeof after !== "number" || typeof threshold !== "number") continue;
    const maximum = warnings.find(
      ({ code, context }) =>
        code === "source_employee_maximum_exceeded" &&
        context.employee_id === employee_id &&
        context.period_start === period_start &&
        context.period_end_exclusive === period_end_exclusive &&
        context.after_paid_minutes === after &&
        typeof context.threshold_minutes === "number",
    );
    if (maximum) {
      overtime.set(maximum, after - threshold);
      paired.add(warning);
    }
  }
  return warnings
    .filter((warning) => !paired.has(warning))
    .map((finding) => ({ finding, overtime: overtime.get(finding) }));
}

/** A shift can change the paid hours of another week. Name the exact dates. */
export function sharedPayText(
  { code, context }: Finding,
  who?: string,
  overtime?: number,
) {
  if (
    !isOutgoingWarning(code) &&
    code !== "employee_minimum_shortfall_worsened"
  )
    return null;
  const {
    period_start,
    period_end_exclusive,
    after_paid_minutes: after,
    threshold_minutes: limit,
  } = context;
  if (
    typeof period_start !== "string" ||
    typeof period_end_exclusive !== "string" ||
    typeof after !== "number" ||
    typeof limit !== "number"
  )
    return null;
  const person =
    who ??
    (isOutgoingWarning(code) ? "The previous employee" : "This employee");
  const end = inclusiveEnd(period_end_exclusive);
  if (!end) return null;
  const range = rangeWithYear(period_start, end);
  const total = `${person} has ${formatHours(after)} for ${range}`;
  switch (code) {
    case "source_employee_maximum_exceeded":
      return `${total}${overtime === undefined ? "" : ` (${formatHours(overtime)} overtime)`}, ${formatHours(after - limit)} over the maximum`;
    case "source_employee_overtime_increased":
      return `${total}, including ${formatHours(after - limit)} of overtime`;
    case "employee_minimum_shortfall_worsened":
      return `${total}, ${formatHours(limit - after)} under the minimum`;
    default:
      return null;
  }
}
