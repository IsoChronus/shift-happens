import {
  boardShiftClock,
  positionLabel,
  shiftsForRest,
  type AssignmentIndex,
} from "./board";
import { formatHours, hoursText } from "./duration";
import { editorFindingLabel, isOutgoingWarning } from "./editorText";
import type { Employee, TimeOfDay } from "./employees";
import { moveDate } from "./localDate";
import { displayShiftInterval } from "./localDateTime";
import type { Candidate, Finding, Projection } from "./scheduleEditor";
import type { Assignment } from "./schedules";
import {
  computeCandidateRestContext,
  type createRestLookup,
  daysInARowWith,
  prepareRestCalculation,
  type SchedulingPolicy,
} from "./schedulingPolicy";

/** The `kind` of working a weekend that the rotation has off. */
export const WEEKEND_OFF = "a weekend off";

/** A candidate's summary cannot acknowledge a change to somebody else's
 * hours or an overlapping shift's minimum in another period. */
export function shownWarningIds(candidate: Candidate) {
  return candidate.warnings.flatMap(({ code, warning_id }) =>
    isOutgoingWarning(code) || code === "employee_minimum_shortfall_worsened"
      ? []
      : warning_id,
  );
}

/** Why someone is not a clean choice for a shift. */
export interface CandidateReason {
  /** Reads on after a name: "only 8 h after their M". */
  readonly text: string;
  /** The same in a few words, for a tight space: "8 h rest". */
  readonly tag: string;
  /** What sort of problem it is, after "with": "overtime", "short rest". */
  readonly kind: string;
  /** How big a problem it is. Only the order matters. Hours count rounded, so
   * that a few minutes never outrank a second problem. */
  readonly weight: number;
}

export interface RankedCandidate {
  readonly candidate: Candidate;
  readonly employeeId: string;
  readonly name: string;
  /** "caution" costs something. "off" is blocked or already at work then. */
  readonly tone: "ready" | "caution" | "off";
  /**
   * False when the app refuses to save it. Someone already at work then is
   * "off" but can still be given the shift on purpose, as a double shift.
   */
  readonly assignable: boolean;
  /** Biggest problem first. Empty when they are ready. */
  readonly reasons: readonly CandidateReason[];
  /** All the reasons, or how a ready person stands with their hours. */
  readonly summary: string;
  /** The shift they are already working then. */
  readonly clash: Assignment | null;
  readonly hoursBefore: number;
  readonly hoursAfter: number;
}

/** "22.5 → 34 h", for the week the shift is in. */
export function hoursChange({
  hoursBefore,
  hoursAfter,
}: Pick<RankedCandidate, "hoursBefore" | "hoursAfter">): string {
  return `${hoursText(hoursBefore)} → ${formatHours(hoursAfter)}`;
}

/** With no ready or caution candidates, distinguish overlap from a hard rule. */
export function noFreeCandidates(ranked: readonly RankedCandidate[]): string {
  return ranked.some((person) => person.assignable)
    ? "Everyone eligible already has an overlapping shift."
    : "No one can work this shift.";
}

/** Why someone is out, after their name: "has M", "is on approved time off". */
export function whyNot({
  assignable,
  clash,
  reasons,
  summary,
}: Pick<
  RankedCandidate,
  "assignable" | "clash" | "reasons" | "summary"
>): string {
  if (assignable && clash) return `has ${positionLabel(clash)}`;
  const text = reasons[0]?.text ?? summary;
  if (/^(on|not) /u.test(text)) return `is ${text}`;
  return text.startsWith("no ") ? `has ${text}` : text;
}

const minutes = (value: unknown) => (typeof value === "number" ? value : 0);
const plural: Record<TimeOfDay, string> = {
  day: "days",
  evening: "evenings",
  night: "nights",
};
const TOO_MANY_DAYS = "too many days in a row";
function daysInARow(days: number): CandidateReason {
  const text = `${days > 0 ? days : "too many"} days in a row`;
  return { text, tag: text, kind: TOO_MANY_DAYS, weight: 4 };
}
const always = (text: string): CandidateReason => ({
  text,
  tag: text,
  kind: text,
  weight: 0,
});

function blockerReason({ code }: Finding, target: Assignment): CandidateReason {
  switch (code) {
    case "approved_pto_conflict":
      return always("on approved time off");
    case "availability_hard_conflict":
      return always("not available then");
    case "explicit_availability_missing":
      return always("no availability entered for all of it");
    case "employee_restriction":
      return always("never works at that time");
    case "shift_template_restriction":
      return always("does not work this shift");
    case "position_restriction":
      return always(`does not work ${positionLabel(target)}`);
    case "day_capability_missing":
      return always(`does not work ${plural.day}`);
    case "evening_capability_missing":
      return always(`does not work ${plural.evening}`);
    case "night_capability_missing":
      return always(`does not work ${plural.night}`);
    case "ortho_or_capability_missing":
      return always(`is not trained for ${positionLabel(target)}`);
    case "weekend_capability_missing":
      return always("does not work weekends");
    case "holiday_capability_missing":
      return always("does not work holidays");
    case "maximum_paid_minutes_exceeded":
      return always("would exceed maximum paid hours");
    case "employee_ineligible":
      return always("is inactive or archived");
    case "assignment_locked":
      return always("cannot be assigned while this shift is locked");
    case "candidate_eligibility_data_incomplete":
    case "incomplete_data":
      return always("has incomplete rule data");
    default: {
      const label = editorFindingLabel(code);
      return always(label.charAt(0).toLowerCase() + label.slice(1));
    }
  }
}

/** Null when another reason already says it, or when it is about whoever has
 * the shift now and so tells nobody apart. */
function warningReason(
  { code, context }: Finding,
  { weekly_overtime_minutes, added_paid_minutes }: Candidate,
): CandidateReason | null {
  if (isOutgoingWarning(code)) return null;
  switch (code) {
    // The other shift is named below.
    case "employee_assignment_overlap":
    case "multiple_shifts_same_day":
      return null;
    case "employee_minimum_shortfall_worsened":
      return {
        text: "falls further below the minimum after shared hours are counted",
        tag: "under minimum",
        kind: "below minimum",
        weight: 5,
      };
    case "projected_overtime": {
      // A shift inside another can leave overtime unchanged. A longer
      // overlapping shift can even reduce paid time by adding a lunch.
      const extra = Math.min(weekly_overtime_minutes, added_paid_minutes);
      const over = formatHours(extra > 0 ? extra : weekly_overtime_minutes);
      return {
        text:
          extra <= 0
            ? `still ${over} overtime`
            : extra < weekly_overtime_minutes
              ? `${over} more overtime (${formatHours(weekly_overtime_minutes)} total)`
              : `${over} overtime`,
        tag: `${extra > 0 ? "+" : ""}${over} over`,
        kind: "overtime",
        // Never as big as a rest that is too short; preserve exact minute granularity.
        weight: 6 + Math.min(3, Math.max(0, extra) / 240),
      };
    }
    case "requested_pto_overlap":
      return {
        text: "asked for this time off",
        tag: "asked off",
        kind: "requested time off",
        weight: 5.5,
      };
    case "maximum_paid_minutes_exceeded": {
      const over =
        minutes(context.after_paid_minutes) -
        minutes(context.maximum_paid_minutes);
      // The overtime of that week already says it when both limits are equal.
      if (
        over > 0 &&
        over === weekly_overtime_minutes &&
        moveDate(String(context.period_start), 7) ===
          context.period_end_exclusive
      )
        return null;
      return {
        text:
          over > 0
            ? `${formatHours(over)} above their hour limit`
            : "above their hour limit",
        tag: "over limit",
        kind: "too many hours",
        weight: 5,
      };
    }
    case "max_consecutive_workdays":
      // A long list comes without the numbers behind each warning.
      return daysInARow(minutes(context.limit) + minutes(context.excess));
    case "weekday_availability_missing":
      return {
        text: "not set up to work weekdays",
        tag: "not weekdays",
        kind: "weekday work",
        weight: 4,
      };
    case "holiday_group_mismatch":
      return {
        text: "their holiday group is off",
        tag: "holiday off",
        kind: "a holiday off",
        weight: 4,
      };
    case "weekend_off_rotation":
      return {
        text: "their weekend off",
        tag: "weekend off",
        kind: WEEKEND_OFF,
        weight: 3,
      };
    case "preferred_time_mismatch":
      return {
        text: "not their preferred time of day",
        tag: "other shift type",
        kind: "a time they do not prefer",
        weight: 2,
      };
    case "preferred_availability_not_met":
      return {
        text: "outside the times they prefer",
        tag: "outside preferred hours",
        kind: "a time they do not prefer",
        weight: 2,
      };
    default: {
      const label = editorFindingLabel(code);
      const text = label.charAt(0).toLowerCase() + label.slice(1);
      return { text, tag: text, kind: text, weight: 3.5 };
    }
  }
}

/** Whether someone's minimum counts two weeks, unlike the week's hours. */
export function isTwoWeekMinimum(minimum: Projection): boolean {
  return moveDate(minimum.period_start, 7) < minimum.period_end_exclusive;
}

function minimumAmount(minimum: Projection, n: number): string {
  return minimum.metric === "paid_minutes"
    ? formatHours(n)
    : `${n} ${n === 1 ? "shift" : "shifts"}`;
}

/** The outgoing employee's hours or shift count when removing this shift. */
export function minimumAfterRemoval(minimum: Projection | null) {
  if (
    !minimum?.complete ||
    minimum.required === null ||
    minimum.shortfall_after <= minimum.shortfall_before
  )
    return null;
  const after = minimumAmount(minimum, minimum.after);
  const short = minimumAmount(minimum, minimum.shortfall_after);
  return `Without it they have ${after}${isTwoWeekMinimum(minimum) ? " in two weeks" : ""}, ${short} under their minimum.`;
}

function standing(
  { minimum, weekly_paid_minutes }: Candidate,
  employee: Employee | undefined,
): string {
  if (minimum?.complete && minimum.required !== null) {
    const left = minimum.shortfall_after;
    const isTwoWeek = isTwoWeekMinimum(minimum);
    const name = isTwoWeek ? "two-week minimum" : "minimum";
    if (left > 0)
      return `still ${minimumAmount(minimum, left)} under their ${name}`;
    return minimum.shortfall_before > 0
      ? `brings them to ${minimumAmount(minimum, minimum.after)}${isTwoWeek ? " in two weeks" : ""}`
      : `already at their ${name}`;
  }
  if (employee?.employment_type === "prn" && employee.minimum_period === "none")
    return "PRN, no minimum hours";
  return `${formatHours(weekly_paid_minutes)} that week`;
}

function shortGap(rest: number, side: "before" | "after", shift: Assignment) {
  const place = `${side} their ${positionLabel(shift)}`;
  return {
    rest,
    text: rest > 0 ? `only ${formatHours(rest)} ${place}` : `right ${place}`,
  };
}

const toneOrder = { ready: 0, caution: 1, off: 2 } as const;

/** The biggest problem decides, then the next one. Fewer problems win. */
function compareReasons(a: RankedCandidate, b: RankedCandidate): number {
  const length = Math.max(a.reasons.length, b.reasons.length);
  for (let i = 0; i < length; i++) {
    const difference =
      (a.reasons[i]?.weight ?? 0) - (b.reasons[i]?.weight ?? 0);
    if (difference) return difference;
  }
  return 0;
}

/**
 * Everyone who could be given a shift, best choice first: nothing against it,
 * then the smallest trade-off, then who cannot. The editor's own check says
 * nothing about rest and counts days in a row only inside the schedule, so
 * both come from the shifts on screen and right next to them.
 */
export function rankCandidates(
  candidates: readonly Candidate[],
  target: Assignment,
  roster: Pick<
    AssignmentIndex,
    "byPerson" | "beside" | "employeesById" | "label"
  >,
  policy: SchedulingPolicy,
  /** Reuse one person's shift and day indexes when reviewing many openings. */
  lookup?: ReturnType<typeof createRestLookup>,
): readonly RankedCandidate[] {
  const { employeesById, label } = roster;
  const prepared = prepareRestCalculation(target, policy);

  const ranked = candidates.map((candidate): RankedCandidate => {
    const id = candidate.employee_id;
    const indexed = lookup?.(id, prepared);
    const shifts = indexed ? [] : shiftsForRest(roster, id);
    const rest = indexed ?? computeCandidateRestContext(id, shifts, prepared);
    const { previousShift, nextShift } = rest;
    const blocked = candidate.status === "blocked";
    const clash = rest.overlap
      ? rest.restBeforeMinutes !== null && rest.restBeforeMinutes < 0
        ? previousShift
        : nextShift
      : null;

    let reasons: CandidateReason[];
    if (blocked)
      reasons = candidate.blockers.map((f) => blockerReason(f, target));
    else {
      reasons = candidate.warnings.flatMap(
        (f) => warningReason(f, candidate) ?? [],
      );
      if (clash)
        reasons.push({
          text: `already working ${positionLabel(clash)} ${clash.schedule_date === target.schedule_date ? boardShiftClock(clash) : displayShiftInterval(clash)}`,
          tag: `has ${positionLabel(clash)}`,
          kind: "a shift at the same time",
          weight: 100,
        });
      const gaps: { rest: number; text: string }[] = [];
      if (!clash && rest.shortBefore && previousShift)
        gaps.push(
          shortGap(rest.restBeforeMinutes ?? 0, "after", previousShift),
        );
      if (!clash && rest.shortAfter && nextShift)
        gaps.push(shortGap(rest.restAfterMinutes ?? 0, "before", nextShift));
      if (gaps.length) {
        const shortest = Math.min(...gaps.map((gap) => gap.rest));
        reasons.push({
          text: gaps.map((gap) => gap.text).join(" and "),
          tag: shortest > 0 ? `${formatHours(shortest)} rest` : "no rest",
          kind: "short rest",
          weight: gaps.reduce(
            (total, gap) =>
              total + Math.max(0, (policy.minimumRestMinutes - gap.rest) / 60),
            10,
          ),
        });
      }
      const sameDay = indexed
        ? indexed.sameDay
        : shifts.find(
            (s) =>
              s.schedule_date === target.schedule_date && s.id !== target.id,
          );
      if (sameDay)
        reasons.push({
          text:
            clash || rest.short
              ? "another shift that day"
              : `also works ${positionLabel(sameDay)} that day`,
          tag: "second shift",
          kind: "a second shift that day",
          // The rest or overlap already sets the priority for this double.
          weight: clash || rest.short ? 0 : 4.5,
        });
      const days = indexed?.run ?? daysInARowWith(target.schedule_date, shifts);
      if (days > policy.maxConsecutiveWorkdays) {
        reasons = reasons.filter((r) => r.kind !== TOO_MANY_DAYS);
        reasons.push(daysInARow(days));
      }
      reasons.sort((a, b) => b.weight - a.weight);
    }

    return {
      candidate,
      employeeId: id,
      name: label(id, candidate.display_name),
      tone: blocked || clash ? "off" : reasons.length ? "caution" : "ready",
      assignable: !blocked,
      reasons,
      summary: reasons.length
        ? reasons.map((r) => r.text).join(", ")
        : standing(candidate, employeesById.get(id)),
      clash,
      hoursBefore: Math.max(
        0,
        candidate.weekly_paid_minutes - candidate.added_paid_minutes,
      ),
      hoursAfter: candidate.weekly_paid_minutes,
    };
  });

  // Of two ready people, whoever is furthest short of their minimum comes first.
  const shortfallScore = ({ candidate: { minimum } }: RankedCandidate) =>
    minimum?.complete && minimum.shortfall_before > 0
      ? minimum.metric === "paid_minutes"
        ? minimum.shortfall_before
        : minimum.shortfall_before * 480
      : 0;
  return ranked.sort(
    (a, b) =>
      toneOrder[a.tone] - toneOrder[b.tone] ||
      Number(b.assignable) - Number(a.assignable) ||
      // Nobody picks from these by merit. By name they are easy to find.
      (a.tone === "off" ? a.name.localeCompare(b.name) : 0) ||
      compareReasons(a, b) ||
      shortfallScore(b) - shortfallScore(a) ||
      a.hoursAfter - b.hoursAfter ||
      a.name.localeCompare(b.name),
  );
}
