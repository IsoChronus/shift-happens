/** One person's record in plain sentences. */
import { entryPeriod } from "../availability/intervalPreview";
import { appendToGroup } from "../lib/grouping";
import type { UpcomingEntry } from "../lib/availabilityPto";
import {
  dayTitle as dayText,
  shortWeekdays,
  sundayFirst,
  weekdayLabels,
} from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import { formatHours } from "../lib/duration";
import type {
  Employee,
  EmployeeData,
  EmploymentDefaults,
  EmploymentType,
  RestrictionData,
} from "../lib/employees";
import {
  addLocalDays,
  formatLocalDate,
  parseLocalDate,
} from "../lib/localDate";
import type { Position } from "../lib/positionsCoverage";
import { isActive, type RecordStatus } from "../lib/records";
import type { SetSchedule } from "../lib/setSchedules";
import {
  restrictionTargetLabels,
  type ShiftTemplate,
} from "../lib/shiftTemplates";
import { capitalize, plural } from "../lib/text";
import { isWholeDayBlock, restrictionDescription } from "./format";
import { upcomingWeekendSaturdays } from "./personRules";
import type { ScheduleStats } from "./scheduleStats";

const nameList = new Intl.ListFormat("en-US", { type: "conjunction" });
const orList = new Intl.ListFormat("en-US", { type: "disjunction" });

export const typeWords: Record<EmploymentType, string> = {
  full_time: "Full time",
  part_time: "Part time",
  prn: "PRN",
};

export const typeChoices = (["full_time", "part_time", "prn"] as const).map(
  (type) => [type, typeWords[type]] as const,
);

export { dayText };

const periodWords = { week: "each week", two_week: "every two weeks" } as const;

const minimumWords = (data: EmploymentDefaults) =>
  data.minimum_period === "none"
    ? null
    : data.minimum_paid_minutes !== null
      ? formatHours(data.minimum_paid_minutes)
      : plural(data.minimum_assignment_count ?? 0, "shift");

/** "Full time, 40 h a week", short enough for the list. */
export function typeAndMinimum(data: Employee): string {
  const type = typeWords[data.employment_type];
  const least = minimumWords(data);
  if (least === null) return type;
  return `${type}, ${least} ${data.minimum_period === "week" ? "a week" : "every two weeks"}`;
}

/** "Full time, at least 40 h and at most 48 h each week" */
export function hoursSentence(data: EmployeeData): string {
  const least = minimumWords(data);
  const most =
    data.maximum_period !== "none" && data.maximum_paid_minutes !== null
      ? formatHours(data.maximum_paid_minutes)
      : null;
  const type = typeWords[data.employment_type];
  const minimumPeriod =
    data.minimum_period === "none" ? "" : periodWords[data.minimum_period];
  const maximumPeriod =
    data.maximum_period === "none" ? "" : periodWords[data.maximum_period];
  if (least === null)
    return most === null
      ? `${type}, no minimum`
      : `${type}, no minimum, at most ${most} ${maximumPeriod}`;
  if (most === null) return `${type}, at least ${least} ${minimumPeriod}`;
  if (minimumPeriod === maximumPeriod)
    return least === most
      ? `${type}, exactly ${least} ${minimumPeriod}`
      : `${type}, at least ${least} and at most ${most} ${minimumPeriod}`;
  return `${type}, at least ${least} ${minimumPeriod} and at most ${most} ${maximumPeriod}`;
}

/** "Evenings and nights, not on weekends. Trained for ORTHO & OR" */
export function worksSentence(data: EmployeeData): string {
  const times = [
    ...(data.can_work_day_shift ? ["days"] : []),
    ...(data.can_work_evening_shift ? ["evenings"] : []),
    ...(data.can_work_night_shift ? ["nights"] : []),
  ];
  if (times.length === 0) {
    return [
      "No shifts yet",
      ...(data.can_work_ortho_or ? ["Trained for ORTHO & OR"] : []),
    ].join(". ");
  }
  const never = [
    ...(data.can_work_weekends ? [] : ["weekends"]),
    ...(data.can_work_holidays ? [] : ["holidays"]),
  ];
  const base = capitalize(nameList.format(times));
  return [
    base + (never.length ? `, not on ${orList.format(never)}` : ""),
    ...(!data.can_work_weekdays && !data.requires_explicit_availability
      ? ["Weekdays only when entered as available"]
      : []),
    ...(data.can_work_ortho_or ? ["Trained for ORTHO & OR"] : []),
  ].join(". ");
}

const preferenceWords = {
  day: "Days",
  evening: "Evenings",
  night: "Nights",
} as const;
export const prefersSentence = (data: EmployeeData) =>
  data.preferred_time_of_day
    ? preferenceWords[data.preferred_time_of_day]
    : "No preference";

export const holidaySentence = (data: EmployeeData) =>
  data.holiday_group === "none"
    ? "No holiday group"
    : `Group ${data.holiday_group.toUpperCase()}`;

/** "Every other weekend, next Sat Jan 9 and Sun Jan 10" */
export function weekendSentence(data: EmployeeData, today: string): string {
  if (!data.can_work_weekends) return "Does not work weekends";
  if (data.weekend_rotation_pattern === "none") return "Any weekend";
  const next = upcomingWeekendSaturdays(
    today,
    data.weekend_rotation_anchor_date,
  ).find((weekend) => weekend.works);
  if (!next) return "Every other weekend";
  const saturday = parseLocalDate(next.sat);
  const sunday = saturday.ok ? addLocalDays(saturday.value, 1) : null;
  const sundayIso = sunday?.ok ? formatLocalDate(sunday.value) : null;
  const isOngoing =
    today === next.sat || (sundayIso !== null && today === sundayIso);
  const range = `${dayText(next.sat)}${sundayIso ? ` and ${dayText(sundayIso)}` : ""}`;
  return isOngoing
    ? `Every other weekend, this weekend (${range})`
    : `Every other weekend, next ${range}`;
}

export function availabilitySentence(data: EmployeeData): string {
  if (data.requires_explicit_availability)
    return "Only when entered as available for the whole shift";
  if (data.can_work_weekdays)
    return "Any time, apart from what is entered under Time off";
  return "For automatic scheduling on non-holiday weekdays, enter availability for the whole shift";
}

/** "11 shifts, 2 on weekends, 10 nights. Longest run 2 days" */
export function statsSentence(stats: ScheduleStats): string {
  if (stats.shifts === 0) return "No shifts";
  return `${plural(stats.shifts, "shift")}, ${stats.weekends || "none"} on weekends, ${stats.nights ? plural(stats.nights, "night") : "no nights"}. Longest run ${plural(stats.longestRun, "day")}`;
}

/** Keep paused targets in the summary. Validation only applies these blocks
 * while both the person and the target are active. */
export function blockedTargets<T extends RecordStatus>(
  rows: readonly T[] | null,
  targetOf: (row: T) => string,
  targets: readonly (ShiftTemplate | Position)[] | null,
  employeeActive: boolean,
) {
  const ids = rows?.filter(isActive).map(targetOf);
  const labels =
    ids?.length && targets ? restrictionTargetLabels(targets) : null;
  const active = new Map<string, string>();
  if (employeeActive && ids?.length && targets && labels) {
    const blocked = new Set(ids);
    for (const target of targets) {
      if (isActive(target) && blocked.has(target.id))
        active.set(target.id, labels.get(target.id)!);
    }
  }
  const names = ids?.map(
    (id) => labels?.get(id) ?? (targets ? "a removed one" : "…"),
  );
  return { names, active };
}

/** One line for each kind of block, e.g. "Not on Mondays or Tuesdays". */
export function blockedSentences(
  rules: readonly RestrictionData[],
  shifts: readonly string[],
  positions: readonly string[],
): string[] {
  const isWholeDay = (rule: RestrictionData) =>
    rule.restriction_kind === "recurring_day_time_block" &&
    isWholeDayBlock(rule.start_time, rule.end_time);
  const wholeDays = rules
    .filter(isWholeDay)
    .flatMap((rule) => (rule.weekday ? `${weekdayLabels[rule.weekday]}s` : []));
  return [
    ...rules
      .filter((rule) => !isWholeDay(rule))
      .map((rule) =>
        rule.restriction_kind === "time_of_day_block"
          ? restrictionDescription(rule)
          : `Not ${restrictionDescription(rule)}`,
      ),
    ...(wholeDays.length ? [`Not on ${orList.format(wholeDays)}`] : []),
    ...(shifts.length
      ? [
          `Not the ${shifts.length === 1 ? "shift" : "shifts"} ${orList.format(shifts)}`,
        ]
      : []),
    ...(positions.length ? [`Not in ${orList.format(positions)}`] : []),
  ];
}

/** "Femi Adeyemi, shown as Femi A." */
export function nameSentence(data: EmployeeData): string {
  const full = `${data.first_name} ${data.last_name}`;
  return data.display_name === full
    ? full
    : `${full}, shown as ${data.display_name}`;
}

/** "Mon, Wed and Fri: Day 1. Thu: Evening". Empty without a set schedule. */
export function setScheduleSentences(
  schedule: SetSchedule,
  templates: readonly ShiftTemplate[],
  workweekStart: Weekday = "sunday",
): string[] {
  if (!schedule.days.some(Boolean)) return [];
  const names = restrictionTargetLabels(templates);
  const startIdx = sundayFirst.indexOf(workweekStart);
  const ordered = Array.from({ length: 7 }, (_, i) => (startIdx + i) % 7);
  return Array.from({ length: schedule.repeat_weeks }, (_, week) => {
    const byShift = new Map<string, string[]>();
    for (const weekday of ordered) {
      const id = schedule.days[week * 7 + weekday];
      if (!id) continue;
      appendToGroup(byShift, id, shortWeekdays[weekday] ?? "");
    }
    if (byShift.size === 0) return "";
    const text = [...byShift]
      .map(
        ([id, days]) =>
          `${nameList.format(days)}: ${names.get(id) ?? "A removed shift"}`,
      )
      .join(". ");
    return schedule.repeat_weeks === 2 ? `Week ${week + 1}: ${text}` : text;
  }).filter(Boolean);
}

export function timeOffSentence(entry: UpcomingEntry): string {
  const status =
    entry.status === null
      ? availabilityWords[entry.entry_type]
      : ptoWords[entry.status];
  return `${entryPeriod(entry)}, ${status}`;
}

const ptoWords = {
  approved: "approved",
  requested: "asked, not answered",
  denied: "denied",
  canceled: "canceled",
} as const;
const availabilityWords = {
  available: "can work",
  unavailable: "cannot work",
  preferred: "prefers to work",
  hard_block: "must not be scheduled",
} as const;
