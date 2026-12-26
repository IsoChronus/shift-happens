import type { EmployeeData, TimeOfDay } from "./employees";
import type { ShiftTemplateData } from "./shiftTemplates";

/** The order the three always appear in. */
export const TIMES_OF_DAY = [
  "day",
  "evening",
  "night",
] as const satisfies readonly TimeOfDay[];

/** Match the board's built-in Midnight code on compact shift-type labels. */
export const timeOfDayCode: Record<TimeOfDay, string> = {
  day: "D",
  evening: "E",
  night: "M",
};

export const worksField = {
  day: "can_work_day_shift",
  evening: "can_work_evening_shift",
  night: "can_work_night_shift",
} as const satisfies Record<TimeOfDay, keyof EmployeeData>;

export const timeOfDayTitle: Record<TimeOfDay, string> = {
  day: "Day",
  evening: "Evening",
  night: "Night",
};

/** Expand M as Midnight. The scheduling category is still Night. */
export const timeOfDayCodeTitle = { ...timeOfDayTitle, night: "Midnight" };

/** Mirrors scheduling_rules.rs. The night flag is independent of category. */
export function canWorkShiftType(
  employee: EmployeeData,
  category: TimeOfDay,
  night: boolean,
) {
  return (
    (category !== "day" || employee.can_work_day_shift) &&
    (category !== "evening" || employee.can_work_evening_shift) &&
    (!night || employee.can_work_night_shift)
  );
}

/** Display group for live templates. Eligibility still checks both fields. */
export const shiftGroup = (
  shift: Pick<ShiftTemplateData, "is_night_shift" | "time_of_day">,
): TimeOfDay => (shift.is_night_shift ? "night" : shift.time_of_day);

/** A shift flagged as a night counts as one whatever its category says. */
export function timeOfDayOf(shift: {
  readonly shift_night_snapshot: boolean;
  readonly shift_category_snapshot: TimeOfDay;
}): TimeOfDay {
  return shift.shift_night_snapshot ? "night" : shift.shift_category_snapshot;
}

/** Sets the card's fill, ink and edge. See `.tod-*` in kit.css. */
export const timeOfDayClass: Record<TimeOfDay, string> = {
  day: "tod-day",
  evening: "tod-evening",
  night: "tod-night",
};
