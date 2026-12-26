// The rule check lists one finding per shift, person or week. Many of them can
// come from one fact, so the panel and the review read them by cause instead.
import { calendarHref } from "../lib/availabilityPto";
import {
  positionLabel,
  positionWithSlot,
  boardShiftClock,
  type AssignmentIndex,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { dayTitle, monthDay } from "../lib/calendar";
import { moveDate } from "../lib/localDate";
import type { Assignment, Schedule } from "../lib/schedules";
import { shortNames } from "../lib/shortNames";
import { shiftShare } from "../lib/schedulingPolicy";
import { normalizedNote, plural } from "../lib/text";
import {
  affectedAssignments,
  validationCodeLabel,
  type AcceptedFindings,
  type Finding,
  type HoursBalance,
  type Severity,
  type ValidationCode,
  type ValidationResult,
} from "../lib/validation";
import { boardCellKey, type BoardFocus } from "./boardFocus";
import { periodLabel, periodLabelWithYear, periodOf } from "../year/yearPlan";

/** In the order they are listed, after errors. */
const CAUSE_KINDS = [
  "data",
  "unchecked",
  "time-off",
  "unavailable",
  "inactive",
  "skill",
  "rest",
  "overlap",
  "run",
  "overtime",
  "maximum",
  "same-day",
  "asked-off",
  "open",
  "hours",
  "shift-count",
  "preference",
  "preferred-availability",
  "weekend-rotation",
  "holiday-group",
  "weekday",
  "other",
] as const;
export type CauseKind = (typeof CAUSE_KINDS)[number];

/** Every code has a place here, so a new one cannot be left out. */
const kindOfCode: Readonly<Record<ValidationCode, CauseKind>> = {
  invalid_schedule_state: "data",
  corrupt_assignment_state: "data",
  duplicate_schedule_slot: "data",
  incomplete_schedule_slots: "data",
  assignment_outside_schedule_range: "data",
  invalid_assignment_interval: "data",
  assignment_paid_time_mismatch: "data",
  lunch_policy_violation: "data",
  missing_reference: "data",
  validation_input_limit_exceeded: "data",
  validation_output_limit_exceeded: "data",
  hard_rule_data_incomplete: "unchecked",
  incomplete_data: "unchecked",
  two_week_anchor_missing: "unchecked",
  approved_pto_conflict: "time-off",
  availability_hard_conflict: "unavailable",
  explicit_availability_missing: "unavailable",
  inactive_or_archived_employee_assigned: "inactive",
  day_shift_ineligible: "skill",
  evening_shift_ineligible: "skill",
  night_shift_ineligible: "skill",
  ortho_or_ineligible: "skill",
  weekend_ineligible: "skill",
  holiday_ineligible: "skill",
  employee_restriction_conflict: "skill",
  shift_template_restriction_conflict: "skill",
  position_restriction_conflict: "skill",
  minimum_rest_violation: "rest",
  recovery_rule_violation: "rest",
  assignment_overlap_conflict: "overlap",
  consecutive_workdays_exceeded: "run",
  overtime_week_exceeded: "overtime",
  maximum_paid_minutes_exceeded: "maximum",
  multiple_shifts_same_day: "same-day",
  requested_pto_overlap: "asked-off",
  open_shift: "open",
  full_time_week_minimum_not_met: "hours",
  part_time_two_week_minimum_not_met: "hours",
  custom_employee_minimum_not_met: "hours",
  preferred_time_mismatch: "preference",
  preferred_availability_not_met: "preferred-availability",
  weekend_rotation_mismatch: "weekend-rotation",
  holiday_group_mismatch: "holiday-group",
  weekday_availability_missing: "weekday",
};

export interface Cause {
  /** The same for as long as the cause itself lasts. */
  readonly id: string;
  /** A decision note applies only to this set of findings. */
  readonly noteKey: string;
  readonly kind: CauseKind;
  readonly severity: Severity;
  /** Explained by approved time off, so there is nothing to do. */
  readonly state: "open" | "accepted" | "explained";
  readonly findings: readonly Finding[];
}

export function noteKeyFor(findings: readonly Finding[]) {
  return JSON.stringify(findings.map(({ id }) => id).sort());
}

function kindOf(finding: Finding): CauseKind {
  // A version mismatch can bring a code this list does not know yet.
  const kind = kindOfCode[finding.code] ?? "other";
  return kind === "hours" && finding.context.metric === "assignment_count"
    ? "shift-count"
    : kind;
}

/** Findings with the same key share a cause. */
function keyOf(kind: CauseKind, finding: Finding): string {
  switch (kind) {
    // Short rest and missing skills always stand alone, one per case.
    case "rest":
      return `${kind}:${affectedAssignments(finding).sort().join(":") || finding.id}`;
    case "skill":
      return `${kind}:${finding.assignment_id ?? finding.id}`;
    case "other":
      return `${kind}:${finding.id}`;
    // These have little in common beyond their kind.
    case "data":
    case "unchecked":
    case "unavailable":
      return `${kind}:${finding.code}`;
    default:
      return kind;
  }
}

/**
 * Every finding, in exactly one cause: errors first, then warnings in the
 * order above, and last what time off explains. Accepted findings make a cause
 * of their own, so one that turns up later shows as open beside them.
 */
export function groupCauses(
  result: ValidationResult,
  accepted: AcceptedFindings,
): Cause[] {
  const explained = new Set(result.checked?.time_off_findings);
  const causes = new Map<
    string,
    Omit<Cause, "noteKey"> & { findings: Finding[] }
  >();
  for (const finding of result.findings) {
    const { severity } = finding;
    const state =
      severity === "error"
        ? "open"
        : explained.has(finding.id)
          ? "explained"
          : accepted.has(finding.id)
            ? "accepted"
            : "open";
    const kind = kindOf(finding);
    const id =
      state === "explained"
        ? `${state}:${kind}`
        : `${state}:${severity}:${keyOf(kind, finding)}`;
    const cause = causes.get(id);
    if (cause) cause.findings.push(finding);
    else causes.set(id, { id, kind, severity, state, findings: [finding] });
  }
  const rank = (cause: Cause) =>
    (cause.severity === "error" ? 0 : cause.state === "explained" ? 200 : 100) +
    CAUSE_KINDS.indexOf(cause.kind);
  // Sorting is stable, so cases of one kind stay in date order.
  return [...causes.values()]
    .map((cause) => ({ ...cause, noteKey: noteKeyFor(cause.findings) }))
    .sort((a, b) => rank(a) - rank(b));
}

/** Who and what the sentences name. */
export interface CauseNames {
  readonly short: (id: string | null) => string;
  readonly full: (id: string | null) => string;
  readonly shift: (id: string | null) => Assignment | undefined;
}

export function causeNames(roster: AssignmentIndex | undefined): CauseNames {
  const names = roster?.employeeNames ?? new Map<string, string>();
  const short = shortNames(
    Array.from(names, ([id, display_name]) => ({ id, display_name })),
  );
  const full = (id: string | null) => names.get(id ?? "") ?? "Someone";
  return {
    full,
    short: (id) => short.get(id ?? "") ?? full(id),
    shift: (id) => (id ? roster?.get(id) : undefined),
  };
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const amount = (value: unknown) => Number(value) || 0;

function peopleCounts(cause: Cause) {
  const counts = new Map<string, number>();
  for (const { employee_id: id } of cause.findings)
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

const andMore = <T>(
  items: readonly T[],
  limit: number,
  label: (item: T) => string = String,
) =>
  items.length > limit
    ? `${items
        .slice(0, limit - 1)
        .map(label)
        .join(", ")} and ${items.length - limit + 1} more`
    : items.map(label).join(", ");

/** "Carmen, Hana and Femi" */
export function nameList(names: readonly string[], limit = 4): string {
  if (names.length > limit) return andMore(names, limit);
  const last = names.at(-1) ?? "";
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${last}`
    : last;
}

/** The review can span a year or compare schedules across New Year's. */
export const scheduleDates = (
  schedule: Pick<Schedule, "start_date" | "end_date">,
) => periodLabelWithYear(periodOf(schedule));

/** Include the clock and slot when several openings share a position and day. */
export const shiftChip = (row: Assignment) =>
  `${positionWithSlot(row)}, ${dayTitle(row.schedule_date)} ${boardShiftClock(row)}`;

function shiftText(row: Assignment | undefined, date: string | null) {
  if (row) return shiftChip(row);
  return date ? dayTitle(date) : "";
}

/** "the week of Jan 3" or "the two weeks from Jan 3" */
function periodText({ context }: Finding) {
  const start = monthDay(text(context.period_start));
  return context.period === "two_week"
    ? `the two weeks from ${start}`
    : `the week of ${start}`;
}

const categoryWords: Readonly<Record<string, string>> = {
  day: "days",
  evening: "evenings",
  night: "nights",
};

/** "nights", or empty when the person has no single preferred time. */
export const preferredTime = ({ context }: Finding) =>
  categoryWords[text(context.preferred_category)] ?? "";

/** What one finding says about its person, read after the name. */
export function findingText(finding: Finding, names: CauseNames): string {
  const { context } = finding;
  const row = names.shift(finding.assignment_id);
  const shift = shiftText(row, finding.operational_date);
  switch (kindOf(finding)) {
    case "preference": {
      const wants = preferredTime(finding);
      return wants
        ? `works ${shift}, prefers ${wants}`
        : `works ${shift}, not a time they prefer`;
    }
    case "hours":
      return `has ${formatHours(amount(context.total))} of ${formatHours(amount(context.threshold))} in ${periodText(finding)}`;
    case "shift-count":
      return `has ${amount(context.total)} of ${plural(amount(context.threshold), "shift")} in ${periodText(finding)}`;
    case "overtime":
    case "maximum":
      return `has ${formatHours(amount(context.total))} in ${periodText(finding)}, ${formatHours(amount(context.excess))} over ${formatHours(amount(context.threshold))}`;
    case "run":
      return `works ${plural(amount(context.distinct_operational_days), "day")} in a row from ${dayTitle(text(context.run_start))} to ${dayTitle(text(context.run_end))}. The limit is ${amount(context.threshold)}`;
    case "same-day":
      return `works ${plural(amount(context.shift_count), "shift")} on ${dayTitle(text(context.date))}`;
    case "overlap": {
      const other = names.shift(finding.counterpart_assignment_id);
      return `works ${shift}${other ? ` and ${shiftText(other, null)}` : ""}`;
    }
    case "rest": {
      const other = names.shift(finding.counterpart_assignment_id);
      const [first, second] = [row, other]
        .filter((item) => item !== undefined)
        .sort((a, b) =>
          a.actual_start_datetime.localeCompare(b.actual_start_datetime),
        );
      const between =
        first && second
          ? `${shiftText(first, null)}, then ${shiftText(second, null)}. `
          : "";
      return `${between}${context.recovery ? "This shift needs" : "The minimum is"} ${formatHours(amount(context.required_rest_minutes))}${context.recovery ? " to recover" : ""}, so it is ${formatHours(amount(context.deficit_minutes))} short`;
    }
    default:
      return shift;
  }
}

/** Why one shift is flagged, as a sentence for the panel about that shift. */
function shiftProblemText(finding: Finding, names: CauseNames): string {
  const name = names.short(finding.employee_id);
  switch (kindOf(finding)) {
    case "time-off":
      return `${name} has approved time off then.`;
    case "asked-off":
      return `${name} asked for time off then. It has not been answered yet.`;
    case "unavailable":
      return finding.code === "explicit_availability_missing"
        ? `It is outside the times ${name} can work.`
        : `${name} is not available then.`;
    case "inactive":
      return `${name} is inactive or archived.`;
    case "skill":
      return `${skillTitle(finding, names)}.`;
    case "preference": {
      const wants = preferredTime(finding);
      return wants
        ? `${name} prefers ${wants}.`
        : `It is not a time ${name} prefers.`;
    }
    case "preferred-availability":
      return `It is outside the times ${name} prefers.`;
    case "weekend-rotation":
      return `${name} has this weekend off by rotation.`;
    case "holiday-group":
      return `It is not the turn of ${name}’s group to work this holiday.`;
    case "weekday":
      return `${name} is not set up for weekdays, and their available times do not cover this shift.`;
    case "rest":
      return `${name} has ${formatHours(amount(finding.context.gap_minutes))} between generated shifts. ${findingText(finding, names)}.`;
    case "run":
    case "overtime":
    case "maximum":
    case "same-day":
    case "overlap":
    case "hours":
    case "shift-count":
      return `${name} ${findingText(finding, names)}.`;
    default:
      return finding.message;
  }
}

export interface ShiftProblem {
  readonly id: string;
  readonly severity: Severity;
  readonly text: string;
}

/**
 * What a shift that somebody has is flagged for, what needs fixing first.
 * Settled findings do not flag it, as on the board.
 */
export function shiftProblems(
  result: ValidationResult | null,
  settled: ReadonlySet<string>,
  shiftId: string,
  names: CauseNames,
): ShiftProblem[] {
  const problems = (result?.findings ?? [])
    .filter(
      (finding) =>
        finding.code !== "open_shift" &&
        !settled.has(finding.id) &&
        affectedAssignments(finding).includes(shiftId),
    )
    .map((finding) => ({
      id: finding.id,
      severity: finding.severity,
      text: shiftProblemText(finding, names),
    }));
  return [
    ...problems.filter(({ severity }) => severity === "error"),
    ...problems.filter(({ severity }) => severity !== "error"),
  ];
}

function skillTitle(finding: Finding, names: CauseNames) {
  const name = names.short(finding.employee_id);
  const missing = (what: string) => `${name} is not set up for ${what}`;
  const row = names.shift(finding.assignment_id);
  switch (finding.code) {
    case "day_shift_ineligible":
      return missing("day shifts");
    case "evening_shift_ineligible":
      return missing("evening shifts");
    case "night_shift_ineligible":
      return missing("night shifts");
    case "ortho_or_ineligible":
      return missing("ORTHO & OR");
    case "weekend_ineligible":
      return missing("weekends");
    case "holiday_ineligible":
      return missing("holidays");
    case "position_restriction_conflict":
      return `${name} can't work ${row ? positionLabel(row) : "this position"}`;
    case "shift_template_restriction_conflict":
      return `${name} can't work ${row ? row.shift_name_snapshot : "this shift"}`;
    default:
      return `${name} can't work at this time`;
  }
}

/** A shortage only explains a finding when its whole period is inside
 * the dates compared. A surplus elsewhere cannot make up the difference. */
function hoursShortage(result: ValidationResult, cause: Cause) {
  const windows = result.checked?.hours_shortages;
  if (!windows?.length || cause.state === "explained") return null;
  const covers = (window: HoursBalance, { context }: Finding) =>
    text(context.period_start) >= window.start_date &&
    text(context.period_end_exclusive) <= window.end_date_exclusive;
  const relevant = windows.filter((window) =>
    cause.findings.some((finding) => covers(window, finding)),
  );
  const balance = relevant[0];
  if (!balance) return null;
  const minimum = balance.minimum_minutes;
  const shifts = balance.shift_minutes;
  const dates = (window: HoursBalance) =>
    periodLabelWithYear({
      start: window.start_date,
      end: moveDate(window.end_date_exclusive, -1),
    });
  // Report one range at a time. Adding overlapping gaps would count
  // the same shortage twice.
  const range = dates(balance);
  const next = relevant[1];
  const others =
    next && relevant.length === 2
      ? ` ${dates(next)} is short by at least ${formatHours(next.minimum_minutes - next.shift_minutes)}.`
      : relevant.length > 2
        ? ` ${relevant.length - 1} other periods also fall short.`
        : "";
  return {
    minimum,
    shifts,
    short: minimum - shifts,
    range,
    start: balance.start_date,
    lead: `Minimums for those dates total ${formatHours(minimum)}. All shifts together provide ${formatHours(shifts)}.${others}`,
    coversAll: cause.findings.every((finding) =>
      relevant.some((window) => covers(window, finding)),
    ),
  };
}

/** Count accepted misses too, using the same display precision as Fairness. */
function preferenceShare(result: ValidationResult) {
  const total = result.checked?.preference_shifts ?? 0;
  const misses = result.findings.filter(
    (finding) => kindOf(finding) === "preference",
  ).length;
  return total > 0 && misses <= total
    ? shiftShare(total - misses, total)
    : null;
}

const openLead = (count: number) =>
  count === 1
    ? "You can finalize with an open shift. It prints as open so people can ask for it."
    : "You can finalize with open shifts. They print as open so people can ask for them.";

export interface CauseText {
  /** A short name for lists: "Open shifts". */
  readonly label: string;
  /** Who or when, for lists: "Sat 9, Wed 13". */
  readonly summary: string;
  /** The cause as one sentence. */
  readonly title: string;
  /** The figures behind it. */
  readonly lead: string;
  /** Wording specific to the decision before finalizing. */
  readonly reviewTitle?: string;
  readonly suggestion?: string;
  /** The same comparison drives the heading, bars and suggested note. */
  readonly shortage?: ReturnType<typeof hoursShortage>;
}

/** Count actual dates before abbreviating them. "Sat 9" can repeat across months. */
function openDays(findings: readonly Finding[]) {
  const dates = new Set<string>();
  for (const { operational_date } of findings)
    if (operational_date) dates.add(operational_date);
  const days = [...dates];
  const month = days[0]?.slice(0, 7);
  if (days.some((day) => day.slice(0, 7) !== month))
    return andMore(days, 4, dayTitle);
  return andMore(days, 5, (date) => {
    const [weekday, , day] = dayTitle(date).split(" ");
    return `${weekday} ${day}`;
  });
}

/** Share the check-wide preference count across open and accepted causes. */
export function causeTexts(
  causes: readonly Cause[],
  result: ValidationResult | null,
  names: CauseNames,
): ReadonlyMap<Cause, CauseText> {
  const texts = new Map<Cause, CauseText>();
  if (!result) return texts;
  const share = causes.some((cause) => cause.kind === "preference")
    ? preferenceShare(result)
    : null;
  for (const cause of causes)
    texts.set(cause, causeText(cause, result, names, share));
  return texts;
}

function causeText(
  cause: Cause,
  result: ValidationResult,
  names: CauseNames,
  share: string | null,
): CauseText {
  const { findings, kind } = cause;
  const first = findings[0]!;
  const n = findings.length;
  const people = [...peopleCounts(cause)].sort((a, b) => b[1] - a[1]);
  const name = names.short(first.employee_id);
  const who = andMore(people, 4, ([id, times]) => {
    const label = names.short(id);
    if (times === 1) return label;
    return times === 2 ? `${label} twice` : `${label} ${times} times`;
  });
  // "3 people are" or, for one, "Ben is"
  const subject = (one: string, many: string) =>
    people.length === 1
      ? `${name} ${one}`
      : `${plural(people.length, "person", "people")} ${many}`;
  const shifts = (one: string, many: string) =>
    `${plural(n, "shift")} ${n === 1 ? one : many}`;
  // Cases that stand alone say when, so two of one person can be told apart.
  const day = first.operational_date && dayTitle(first.operational_date);
  const onDay = (title: string) => (day ? `${title}, ${day}` : title);
  const { message } = first;

  if (cause.state === "explained")
    return {
      label: "Explained by time off",
      summary: who,
      title: `${n} ${n === 1 ? "is" : "are"} explained by time off`,
      lead: `${nameList(people.map(([id]) => names.short(id)))} ${people.length === 1 ? "is" : "are"} under their minimum in a period with approved time off. Nothing to do.`,
    };

  switch (kind) {
    case "open":
      return {
        label: "Open shifts",
        summary: openDays(findings),
        title: shifts("is still open", "are still open"),
        reviewTitle: shifts("has nobody yet", "have nobody yet"),
        lead: openLead(n),
        // No number: the note stays when some of these shifts are filled later.
        suggestion: "Finalize with these shifts open.",
      };
    case "hours": {
      const shortage = hoursShortage(result, cause);
      const balance = result.checked?.hours;
      return {
        label: "Hours under a minimum",
        shortage,
        suggestion: shortage?.coversAll
          ? "Not enough shifts to meet every minimum."
          : "",
        summary: shortage ? "Too few hours in the schedule" : who,
        title: shortage
          ? `At least ${formatHours(shortage.short)} short for ${shortage.range}`
          : subject(
              "is under their minimum hours",
              "are under their minimum hours",
            ),
        lead: shortage
          ? shortage.lead
          : balance
            ? "Check each person’s week or pay period before moving shifts."
            : message,
      };
    }
    case "shift-count":
      return {
        label: "Shifts under a minimum",
        summary: who,
        title: subject(
          "is under their minimum number of shifts",
          "are under their minimum number of shifts",
        ),
        lead: "",
      };
    case "preference":
      return {
        label: "Not their preferred time",
        summary: who,
        title: shifts(
          "is at a time they would not pick",
          "are at a time they would not pick",
        ),
        reviewTitle: shifts(
          "is at a time they wouldn’t pick",
          "are at a time they wouldn’t pick",
        ),
        lead: `Time of day is a preference.${share === null ? "" : ` ${share} of shifts for people with a stated preference match it.`}`,
      };
    case "rest":
      return {
        label: "Short rest",
        summary: `${name}, ${formatHours(amount(first.context.gap_minutes))}`,
        title: onDay(
          `${name} has ${formatHours(amount(first.context.gap_minutes))} between generated shifts`,
        ),
        lead: `${findingText(first, names)}.`,
      };
    case "skill":
      return {
        label: "Can't work this shift",
        summary: onDay(name),
        title: onDay(skillTitle(first, names)),
        lead: `${findingText(first, names)}. ${findings.map((f) => f.message).join(" ")}`,
      };
    case "run":
      return {
        label: "Too many days in a row",
        summary: who,
        title:
          n === 1
            ? `${name} works ${plural(amount(first.context.distinct_operational_days), "day")} in a row`
            : subject(
                "works too many days in a row",
                "work too many days in a row",
              ),
        lead: `The limit is ${plural(amount(first.context.threshold), "day")} in a row.`,
      };
    case "overtime":
      return {
        label: "Overtime",
        summary: who,
        title: subject("works overtime", "work overtime"),
        lead: `Overtime starts after ${formatHours(amount(first.context.threshold))} in a week.`,
      };
    case "maximum":
      return {
        label: "Over a maximum",
        summary: who,
        title: subject(
          "is over their maximum hours",
          "are over their maximum hours",
        ),
        lead: "",
      };
    case "same-day":
      return {
        label: "More than one shift a day",
        summary: who,
        title: subject(
          "works more than one shift in a day",
          "work more than one shift in a day",
        ),
        lead: "",
      };
    case "overlap":
      return {
        label: "Overlapping shifts",
        summary: who,
        title: subject("has overlapping shifts", "have overlapping shifts"),
        lead: "",
      };
    case "time-off":
      return {
        label: "During approved time off",
        summary: who,
        title: shifts(
          "is during approved time off",
          "are during approved time off",
        ),
        lead: `Give ${n === 1 ? "this shift" : "these shifts"} to someone else, or change the time off.`,
      };
    case "asked-off":
      return {
        label: "During time off asked for",
        summary: who,
        title: shifts(
          "is during time off someone asked for",
          "are during time off people asked for",
        ),
        lead: "This time off has not been answered yet.",
      };
    case "unavailable":
      return {
        label: "Not available",
        summary: who,
        title:
          first.code === "explicit_availability_missing"
            ? shifts(
                "is outside the times the person can work",
                "are outside the times people can work",
              )
            : shifts(
                "is at a time the person is not available",
                "are at a time people are not available",
              ),
        lead: "",
      };
    case "inactive":
      return {
        label: "No longer on staff",
        summary: who,
        title: shifts(
          "is given to someone inactive or archived",
          "are given to people who are inactive or archived",
        ),
        lead: `Give ${n === 1 ? "it" : "them"} to someone else, or make the person active again.`,
      };
    case "preferred-availability":
      return {
        label: "Outside preferred times",
        summary: who,
        title: shifts(
          "is outside the times they prefer",
          "are outside the times they prefer",
        ),
        lead: "A preference, not a rule.",
      };
    case "weekend-rotation":
      return {
        label: "Weekend rotation",
        summary: who,
        title: shifts(
          "is on a weekend off by rotation",
          "are on a weekend off by rotation",
        ),
        lead: "",
      };
    case "holiday-group":
      return {
        label: "Holiday groups",
        summary: who,
        title: `${plural(n, "holiday shift")} ${n === 1 ? "is" : "are"} outside the holiday group`,
        lead: "The group whose turn it is should work this holiday.",
      };
    case "weekday":
      return {
        label: "Weekdays",
        summary: who,
        title: `${plural(n, "weekday shift")} ${n === 1 ? "is with someone" : "are with people"} not set up for weekdays`,
        lead: `Their available times do not cover ${n === 1 ? "this shift" : "these shifts"} either.`,
      };
    case "unchecked":
      return {
        label: "Could not be checked",
        summary: who || validationCodeLabel(first.code),
        title:
          first.code === "two_week_anchor_missing"
            ? "The two-week pay period has no start date"
            : first.code === "incomplete_data"
              ? "Some preferences could not be checked"
              : "Some rules could not be checked",
        lead: message,
      };
    case "data":
    case "other":
      return {
        label: validationCodeLabel(first.code),
        summary: who || (n > 1 ? `${n} places` : ""),
        title: validationCodeLabel(first.code),
        lead: message,
      };
  }
}

/** Weekly and two-week minimums may have different start weekdays.
 * Give each distinct period its own column with the exact dates. */
export function shortHoursTable(cause: Cause) {
  const columns = new Map<string, string>();
  const rows = new Map<
    string,
    {
      employeeId: string;
      total: number;
      cells: Map<string, number>;
    }
  >();
  for (const { employee_id: id, context } of cause.findings) {
    const start = text(context.period_start);
    const until = text(context.period_end_exclusive);
    if (!id || !start || !until) continue;
    const key = `${start}/${until}`;
    if (!columns.has(key))
      columns.set(key, periodLabel({ start, end: moveDate(until, -1) }));
    const row = rows.get(id) ?? {
      employeeId: id,
      total: 0,
      cells: new Map<string, number>(),
    };
    const short = amount(context.shortfall);
    row.total += short;
    row.cells.set(key, short);
    rows.set(id, row);
  }
  return {
    columns: [...columns.keys()]
      .sort()
      .map((key) => ({ key, label: columns.get(key)! })),
    rows: [...rows.values()].sort((a, b) => b.total - a.total),
  };
}

/** What a cause lights up on the board. */
export function causeFocus(cause: Cause): BoardFocus {
  const flagged = new Set(cause.findings.flatMap(affectedAssignments));
  const people = peopleCounts(cause);
  const weeks = new Set<string>();
  if (["hours", "shift-count", "overtime", "maximum"].includes(cause.kind))
    for (const { employee_id: id, context } of cause.findings) {
      const end = text(context.period_end_exclusive);
      for (
        let day = text(context.period_start);
        id && day && day < end;
        day = moveDate(day, 1)
      )
        weeks.add(boardCellKey(id, day));
    }
  return {
    source: "causes",
    // An open shift belongs to nobody, so nobody fades.
    ...(people.size ? { litEmployees: new Set(people.keys()) } : {}),
    ...(flagged.size ? { flagged } : {}),
    ...(weeks.size ? { weeks } : {}),
  };
}

/** What to open first: a problem, or else the decision that covers the most. */
export function firstCause(causes: readonly Cause[]): Cause | undefined {
  const open = causes.filter((cause) => cause.state === "open");
  return (
    open.find((cause) => cause.severity === "error") ??
    [...open].sort((a, b) => b.findings.length - a.findings.length)[0]
  );
}

/** The cause that holds every open shift. */
export const OPEN_SHIFTS_CAUSE = "open:warning:open";

/** Stays the same when the cause is accepted or opened again. */
export const causeKey = (id: string) => id.replace(/^(?:open|accepted):/u, "");
/** The cause with this id, also once it was accepted or opened again. */
export const findCause = (causes: readonly Cause[], id: string) =>
  causes.find((cause) => cause.id === id) ??
  causes.find((cause) => causeKey(cause.id) === causeKey(id));

/** The notes kept with an accepted cause, each once. */
export const causeNotes = (cause: Cause, accepted: AcceptedFindings) => [
  ...new Set(cause.findings.flatMap(({ id }) => accepted.get(id)?.note ?? [])),
];

/** "Short staffed" as "Short staffed.", so that more can follow. */
export const asSentence = (note: string) =>
  /[.!?]$/u.test(note) ? note : `${note}.`;

/** What the note field holds once an accepted cause is opened again: every note
 * kept with it, then what was typed for the part that was still open. Nothing
 * else keeps these notes, so the limit for typing does not cut them. */
export function reopenedNote(
  cause: Cause,
  accepted: AcceptedFindings,
  typed = "",
): string {
  const notes = new Set([
    ...causeNotes(cause, accepted),
    normalizedNote(typed),
  ]);
  notes.delete("");
  return [...notes]
    .map((note, index) => (index < notes.size - 1 ? asSentence(note) : note))
    .join(" ");
}

/** An overnight conflict can come from an entry on either side of midnight. */
function availabilityLink(first: Finding, person: string | null) {
  const intervals = first.context.intervals as
    | { source_intervals?: readonly { source_id: string; start: string }[] }
    | undefined;
  const source = intervals?.source_intervals?.[0];
  return calendarHref({
    employee_id: person,
    id: source?.source_id ?? null,
    // Missing availability may have no entry. Open the actual shift date.
    start_date:
      source?.start.slice(0, 10) ??
      first.actual_datetime?.slice(0, 10) ??
      first.operational_date,
  });
}

/** Where the facts behind a cause can be changed. */
export function causeLink(
  cause: Cause,
): { readonly label: string; readonly to: string } | null {
  const first = cause.findings[0]!;
  const person = first.employee_id;
  switch (cause.kind) {
    // Each person has their own minimum. Start with the one who is most short.
    case "hours":
    case "shift-count":
      return {
        label: "Change a minimum",
        to: `/employees?employee=${encodeURIComponent(shortHoursTable(cause).rows[0]?.employeeId ?? person ?? "")}`,
      };
    case "maximum":
      return person && peopleCounts(cause).size === 1
        ? {
            label: "Change their maximum",
            to: `/employees?employee=${encodeURIComponent(person)}`,
          }
        : null;
    case "overtime":
    case "rest":
    case "run":
    case "same-day":
      return { label: "See the rule", to: "/settings?tab=rules" };
    case "unchecked":
      return first.code === "two_week_anchor_missing"
        ? { label: "Set the pay period", to: "/settings?tab=rules" }
        : null;
    case "skill":
      return person
        ? {
            label: "See what they can work",
            to: `/employees?employee=${encodeURIComponent(person)}`,
          }
        : null;
    case "time-off":
    case "asked-off":
    case "unavailable":
    case "preferred-availability":
    case "weekday": {
      const many = peopleCounts(cause).size > 1;
      return {
        label:
          cause.kind === "time-off" || cause.kind === "asked-off"
            ? "See the time off"
            : "See available times",
        to: availabilityLink(first, many ? null : person),
      };
    }
    case "inactive": {
      const archived =
        first.context.archived === true || /\barchived\b/i.test(first.message);
      return person && peopleCounts(cause).size === 1
        ? {
            label: "Open their page",
            to: `/employees?employee=${encodeURIComponent(person)}${archived ? "&show=archived" : ""}`,
          }
        : null;
    }
    case "holiday-group":
      return { label: "See the holidays", to: "/holidays" };
    case "open":
    case "preference":
    case "weekend-rotation":
    case "overlap":
    case "data":
    case "other":
      return null;
  }
}

/** What the check looked at and found in order. Only rules that really ran
 * are listed, so this is empty when part of the check could not. */
export function fineChecks(result: ValidationResult): string[] {
  const { checked } = result;
  if (!checked) return [];
  const found = new Set(result.findings.map(kindOf));
  const { shifts, assigned_shifts: assigned } = checked;
  const evaluatedAll = assigned > 0 && checked.evaluated_shifts === assigned;
  const fine: string[] = [];
  if (!found.has("overtime") && checked.workweeks > 0)
    fine.push("No one works overtime");
  if (!found.has("rest") && checked.rest_gaps > 0) {
    const exempt = checked.rest_exempt_shifts;
    fine.push(
      `${
        checked.rest_after_every_shift
          ? `At least ${formatHours(checked.rest_minutes)} rest between shifts`
          : `At least ${formatHours(checked.rest_minutes)} rest after marked shifts`
      }${exempt > 0 ? `, not counting ${plural(exempt, "shift")} placed by hand` : ""}`,
    );
  }
  if (!found.has("run") && assigned > 0)
    fine.push(
      `No one works more than ${plural(checked.consecutive_days, "day")} in a row`,
    );
  if (!found.has("skill") && evaluatedAll)
    fine.push("Everyone is trained for their shifts");
  if (!found.has("time-off") && evaluatedAll)
    fine.push("No one works during approved time off");
  if (
    !found.has("hours") &&
    !found.has("shift-count") &&
    checked.minimum_periods > 0
  )
    fine.push("Everyone reaches their minimum");
  if (shifts > 0 && assigned === shifts) fine.push("Every shift has someone");
  const low = checked.time_off_findings.length;
  if (low > 0)
    fine.push(
      `${plural(low, "missed minimum")} ${low === 1 ? "is" : "are"} explained by time off`,
    );
  return fine;
}

/** Whether the sentences of a cause already say all that its findings do. */
export function saysEverything({ kind, findings }: Cause): boolean {
  if (kind === "rest" || kind === "skill") return true;
  const [first] = findings;
  return (
    (kind === "data" || kind === "unchecked" || kind === "other") &&
    findings.length === 1 &&
    !first?.assignment_id &&
    !first?.employee_id
  );
}
