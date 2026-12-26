/** The rules behind one person's facts: starting values, checks and wording. */
import type {
  EmployeeData,
  EmployeeDeletion,
  EmploymentDefaults,
} from "../lib/employees";
import {
  addLocalDays,
  displayLocalDate,
  formatLocalDate,
  type LocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { nameError, notesError, plural } from "../lib/text";

/** 40 h, the starting amount when a paid-hours rule is first chosen. */
export const defaultPaidMinutes = 2400;
export const employeeRuleLimit = 1_000_000;

export type MinimumRule = "none" | "hours" | "assignments";

type MinimumFields = Pick<
  EmployeeData,
  "minimum_period" | "minimum_paid_minutes" | "minimum_assignment_count"
>;

export const minimumRuleOf = (data: MinimumFields): MinimumRule =>
  data.minimum_period === "none"
    ? "none"
    : data.minimum_assignment_count !== null
      ? "assignments"
      : "hours";

/** The minimum after choosing another kind, keeping what still applies. */
export function withMinimumRule(
  data: MinimumFields,
  rule: MinimumRule,
): MinimumFields {
  return {
    minimum_period:
      rule === "none"
        ? "none"
        : data.minimum_period === "none"
          ? "week"
          : data.minimum_period,
    minimum_paid_minutes:
      rule === "hours"
        ? (data.minimum_paid_minutes ?? defaultPaidMinutes)
        : null,
    minimum_assignment_count:
      rule === "assignments" ? (data.minimum_assignment_count ?? 1) : null,
  };
}

/** What stops this record from being saved, or "" when nothing does. */
export function employeeError(data: EmployeeData): string {
  const text =
    nameError(data.first_name, "First name") ||
    nameError(data.last_name, "Last name") ||
    nameError(data.display_name, "Display name") ||
    notesError(data.notes);
  if (text) return text;
  const { minimum_paid_minutes: least, maximum_paid_minutes: most } = data;
  const rule = minimumRuleOf(data);
  if (rule === "hours" && (least === null || least <= 0))
    return "Enter valid minimum paid hours.";
  if (least !== null && data.minimum_period === "week" && least > 168 * 60)
    return "Minimum paid hours cannot exceed the 168 hours in a week.";
  if (least !== null && data.minimum_period === "two_week" && least > 336 * 60)
    return "Minimum paid hours cannot exceed the 336 hours in two weeks.";
  const count = data.minimum_assignment_count;
  if (
    rule === "assignments" &&
    (count === null ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > employeeRuleLimit)
  )
    return "Enter a whole number of shifts from 1 to 1,000,000.";
  if (data.maximum_period !== "none" && (most === null || most <= 0))
    return "Enter valid maximum paid hours.";
  if (most !== null && most > employeeRuleLimit)
    return "Maximum paid hours cannot exceed 16,666 hours and 40 minutes.";
  if (least !== null && most !== null) {
    if (data.minimum_period === data.maximum_period && least > most)
      return "Minimum paid hours cannot exceed the maximum for the same period.";
    if (
      (data.minimum_period === "week" &&
        data.maximum_period === "two_week" &&
        least * 2 > most) ||
      (data.minimum_period === "two_week" &&
        data.maximum_period === "week" &&
        least > most * 2)
    )
      return "Minimum paid hours can’t be met within the maximum paid hours.";
  }
  if (data.weekend_rotation_pattern === "every_other_weekend") {
    const anchor = parseLocalDate(data.weekend_rotation_anchor_date ?? "");
    const day = anchor.ok ? localWeekday(anchor.value) : null;
    if (day !== 0 && day !== 6) return "Choose a Saturday or Sunday they work.";
  }
  return "";
}

export const blankEmployee: Omit<EmployeeData, keyof EmploymentDefaults> = {
  first_name: "",
  last_name: "",
  display_name: "",
  employment_type: "full_time",
  active_status: "active",
  holiday_group: "none",
  can_work_day_shift: true,
  can_work_evening_shift: true,
  can_work_night_shift: false,
  can_work_weekdays: true,
  can_work_weekends: true,
  can_work_holidays: true,
  can_work_ortho_or: false,
  preferred_time_of_day: null,
  maximum_paid_minutes: null,
  maximum_period: "none",
  weekend_rotation_pattern: "none",
  weekend_rotation_anchor_date: null,
  notes: null,
};

export function deletionSummary(
  preview: EmployeeDeletion,
  name: string,
): string {
  const parts = [
    [preview.availability_count, "availability entry", "availability entries"],
    [preview.pto_count, "time off entry", "time off entries"],
    [preview.restriction_count, "restriction", "restrictions"],
    [preview.set_schedule_count, "set schedule", "set schedules"],
    [preview.import_name_count, "saved import name", "saved import names"],
  ] as const;
  const owned = parts
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => plural(count, one, many));
  const last = owned.pop();
  const list = owned.length ? `${owned.join(", ")} and ${last}` : last;
  return `${name}${list ? ` and their ${list}` : ""} will be permanently deleted. This can’t be undone.`;
}

/** A Sunday in the editor or on the schedule belongs to the preceding Saturday. */
function weekendSaturday(date: LocalDate) {
  const day = localWeekday(date);
  if (day !== 6 && day !== 0) return null;
  return localDateOrdinal(date) - (day === 0 ? 1 : 0);
}

export function weekendRotation(anchorIso: string | null) {
  const date = anchorIso ? parseLocalDate(anchorIso) : null;
  const anchor = date?.ok ? weekendSaturday(date.value) : null;
  if (anchor === null) return null;
  return (date: LocalDate) => {
    const saturday = weekendSaturday(date);
    return saturday === null ? null : (saturday - anchor) % 14 === 0;
  };
}

export function upcomingWeekendSaturdays(
  todayIso: string,
  anchorIso: string | null,
) {
  const baseParsed = parseLocalDate(todayIso);
  if (!baseParsed.ok) return [];
  const dow = localWeekday(baseParsed.value);
  // Saturday of the current/upcoming weekend
  const daysToSat = dow === 6 ? 0 : dow === 0 ? -1 : 6 - dow;
  const firstSat = addLocalDays(baseParsed.value, daysToSat);
  if (!firstSat.ok) return [];
  const worksWeekend = weekendRotation(anchorIso);
  const items: { sat: string; label: string; works: boolean | null }[] = [];
  for (let i = 0; i < 8; i++) {
    const d = addLocalDays(firstSat.value, i * 7);
    if (!d.ok) break;
    const sat = formatLocalDate(d.value);
    const works = worksWeekend?.(d.value) ?? null;
    items.push({ sat, label: displayLocalDate(sat), works });
  }
  return items;
}

export function anchorGuidance(anchor: string | null) {
  const parsed = anchor ? parseLocalDate(anchor) : null;
  if (!parsed?.ok)
    return "Pick a Saturday or Sunday, or choose a weekend below.";
  const weekday = localWeekday(parsed.value);
  if (weekday === 0) {
    const saturday = addLocalDays(parsed.value, -1);
    return saturday.ok
      ? `Saved as Saturday ${displayLocalDate(formatLocalDate(saturday.value))}, the start of that weekend.`
      : saturday.error.message;
  }
  if (weekday === 6)
    return `Works weekend of ${displayLocalDate(formatLocalDate(parsed.value))}, then every other weekend.`;
  return "This is a weekday. Pick a Saturday or Sunday.";
}
