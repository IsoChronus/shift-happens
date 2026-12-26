import { assignmentsInRange, type AssignmentIndex } from "../lib/board";
import type { RankedCandidate } from "../lib/candidateRanking";
import { isOutgoingWarning } from "../lib/editorText";
import type { Employee } from "../lib/employees";
import { moveDate } from "../lib/localDate";
import { isActive } from "../lib/records";
import type { Candidates } from "../lib/scheduleEditor";
import type { Assignment } from "../lib/schedules";
import {
  anchoredTwoWeekRange,
  createRestLookup,
  employeeMatchesShiftBasics,
  paidOnce,
  prepareRestCalculation,
  type PeriodRange,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";

export interface DominoChain {
  readonly id: string;
  readonly empAId: string;
  readonly empAName: string;
  readonly aWeeklyBefore: number;
  readonly aWeeklyAfter: number;
  readonly shiftA: Assignment;
  readonly empBId: string;
  readonly empBName: string;
}

export type CoverDecision = "accepted" | "next-person" | "next-shift";

/** Removing a double can restore pay in a different week or pay period.
 * The editor calculates that change once for everyone who could take it. */
export function removalExceedsPayLimit({ open }: Candidates) {
  return open.warnings.some(
    ({ code }) =>
      code === "source_employee_overtime_increased" ||
      code === "source_employee_maximum_exceeded",
  );
}

function inPeriod(shift: Assignment, period: PeriodRange): boolean {
  return (
    shift.schedule_date >= period.start &&
    shift.schedule_date < period.endExclusive
  );
}

// A shift just outside the period can share time with a shift in it.
function shiftsNear(roster: AssignmentIndex, period: PeriodRange) {
  const first = moveDate(period.start, -1) || period.start;
  const last = moveDate(period.endInclusive, 1);
  return (id: string) =>
    assignmentsInRange(roster.byPerson.get(id) ?? [], first, last);
}

// One person's paid minutes in the period. Time two of their shifts share
// is paid once, as in every other hours total.
function periodPaidMinutes(
  shifts: readonly Assignment[],
  period: PeriodRange,
): number {
  const paid = paidOnce(shifts);
  let total = 0;
  for (const s of shifts) if (inPeriod(s, period)) total += paid(s);
  return total;
}

/**
 * Suggests 2-step domino chains without overtime when direct assignment of
 * `target` has no clean eligible candidates (or only overtime-triggering fits):
 *   Step 1: Employee B covers an unlocked shift `shiftA` currently held by Employee A
 *   Step 2: Employee A (now relieved of `shiftA`) takes `target`
 * The caller can try another person or skip the shift when giving it up
 * would break a pay limit, regardless of who takes it.
 * Applying a chain saves both steps as one change, and the server's analysis
 * decides what blocks or needs confirmation.
 */
export function* findDominoChains(
  target: Assignment,
  candidateRead: Candidates,
  ranked: readonly RankedCandidate[],
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
  /** Civil time, as the database writes it. */
  now: string,
  absentId: string | undefined,
): Generator<DominoChain, void, CoverDecision> {
  // The current holder takes neither shift in this move.
  if (target.locked || removalExceedsPayLimit(candidateRead)) return;

  const targetRestCalc = prepareRestCalculation(target, policy);
  const { week } = targetRestCalc;
  if (!week) return;
  const otLimit = policy.weeklyOvertimeThresholdMinutes;
  // Nobody can give away a shift they have worked or are working: that would
  // only hide their hours. Once `target` runs, shifts that start with it can
  // still go, and once it is over any shift can, to record what happened.
  const givesFrom =
    target.actual_end_datetime <= now
      ? ""
      : target.actual_start_datetime < now
        ? target.actual_start_datetime
        : now;

  // The editor allows manual assignments with short rest. The direct ranking
  // also checks rest and consecutive days across the edges of the schedule.
  // Keep the editor's staff order for the bounded search.
  const byId = new Map<string, RankedCandidate>();
  for (const person of ranked) byId.set(person.employeeId, person);
  const warnCandidates: RankedCandidate[] = [];
  for (const c of candidateRead.candidates) {
    const person = byId.get(c.employee_id);
    if (
      person?.assignable &&
      person.tone !== "ready" &&
      c.employee_id !== target.assigned_employee_id &&
      c.employee_id !== absentId &&
      c.warnings.every(
        (w) =>
          isOutgoingWarning(w.code) ||
          w.code === "projected_overtime" ||
          w.code === "maximum_paid_minutes_exceeded" ||
          w.code === "max_consecutive_workdays" ||
          w.code === "multiple_shifts_same_day" ||
          w.code === "employee_assignment_overlap",
      )
    )
      warnCandidates.push(person);
  }
  if (warnCandidates.length === 0) return;
  const tradeRest = createRestLookup(roster, policy);

  const shiftsNearWeek = shiftsNear(roster, week);
  const twoWeeks = policy.twoWeekAnchorDate
    ? anchoredTwoWeekRange(
        target.schedule_date,
        policy.twoWeekAnchorDate,
        policy.workweekStart,
      )
    : null;

  // Even people blocked on the target can cover another shift. The editor
  // includes their current paid hours too. Keep roster order for ties.
  const activeStaff: { emp: Employee; before: number }[] = [];
  for (const emp of roster.employeesById.values()) {
    const person = byId.get(emp.id);
    if (
      person &&
      isActive(emp) &&
      emp.id !== absentId &&
      emp.id !== target.assigned_employee_id
    )
      activeStaff.push({ emp, before: person.hoursBefore });
  }
  activeStaff.sort((a, b) => a.before - b.before);

  for (const person of warnCandidates) {
    const { candidate: candA, hoursBefore: aWeeklyBefore } = person;
    const empA = roster.employeesById.get(candA.employee_id);
    if (!empA) continue;
    const nearA = shiftsNearWeek(candA.employee_id);
    const cap = empA.maximum_paid_minutes;
    const twoWeekCap = cap !== null && empA.maximum_period === "two_week";
    if (twoWeekCap && !twoWeeks) continue;
    const nearPeriod =
      twoWeekCap && twoWeeks ? shiftsNear(roster, twoWeeks)(empA.id) : null;
    const usedCovers = new Set<string>();
    const aSameDayConflict = candA.warnings.some(
      (w) => w.code === "multiple_shifts_same_day",
    );
    const targetForA: Assignment = {
      ...target,
      assigned_employee_id: candA.employee_id,
      open_shift: false,
    };

    for (const shiftA of nearA) {
      if (shiftA.id === target.id || shiftA.locked) continue;
      if (shiftA.actual_start_datetime < givesFrom) continue;
      if (!inPeriod(shiftA, week)) continue;
      if (aSameDayConflict && shiftA.schedule_date !== target.schedule_date)
        continue;
      const restA = tradeRest(candA.employee_id, targetRestCalc, shiftA);
      if (
        restA.sameDay ||
        restA.overlap ||
        restA.short ||
        restA.run > policy.maxConsecutiveWorkdays
      )
        continue;
      // Recount A's week with `shiftA` gone and `target` added. Time
      // `shiftA` shared with another of A's shifts stays paid.
      const aWeeklyAfter = periodPaidMinutes(
        [...nearA.filter((s) => s.id !== shiftA.id), targetForA],
        week,
      );
      if (
        aWeeklyAfter > otLimit ||
        (empA.maximum_period === "week" && cap !== null && aWeeklyAfter > cap)
      )
        continue;
      // The pay-period anchor can fall midweek. Giving up a shift before it
      // cannot make room under a maximum on the other side.
      if (
        nearPeriod &&
        twoWeeks &&
        cap !== null &&
        periodPaidMinutes(
          [...nearPeriod.filter((s) => s.id !== shiftA.id), targetForA],
          twoWeeks,
        ) > cap
      )
        continue;

      const shiftARestCalc = prepareRestCalculation(shiftA, policy);
      for (const { emp: empB, before } of activeStaff) {
        // Anyone whose shifts overlap `shiftA` fails the rest check below, so
        // it always adds its full paid time here.
        const after = before + shiftA.shift_paid_minutes_snapshot;
        if (after > otLimit) break;
        if (empB.id === candA.employee_id || usedCovers.has(empB.id)) continue;
        if (empB.maximum_paid_minutes !== null) {
          if (empB.maximum_period === "week") {
            if (after > empB.maximum_paid_minutes) continue;
          } else if (empB.maximum_period === "two_week") {
            const bTwoWeeks = policy.twoWeekAnchorDate
              ? anchoredTwoWeekRange(
                  shiftA.schedule_date,
                  policy.twoWeekAnchorDate,
                  policy.workweekStart,
                )
              : null;
            if (!bTwoWeeks) continue;
            const bNearPeriod = shiftsNear(roster, bTwoWeeks)(empB.id);
            const shiftAForB: Assignment = {
              ...shiftA,
              assigned_employee_id: empB.id,
              open_shift: false,
            };
            if (
              periodPaidMinutes([...bNearPeriod, shiftAForB], bTwoWeeks) >
              empB.maximum_paid_minutes
            )
              continue;
          }
        }
        if (!employeeMatchesShiftBasics(empB, shiftA)) continue;

        const restB = tradeRest(empB.id, shiftARestCalc);
        if (
          restB.sameDay ||
          restB.overlap ||
          restB.short ||
          restB.run > policy.maxConsecutiveWorkdays
        )
          continue;

        const decision = yield {
          id: `${candA.employee_id}:${shiftA.id}:${empB.id}`,
          empAId: candA.employee_id,
          empAName: empA.display_name,
          aWeeklyBefore,
          aWeeklyAfter,
          shiftA,
          empBId: empB.id,
          empBName: empB.display_name,
        };
        if (decision === "accepted") usedCovers.add(empB.id);
        if (decision !== "next-person") break;
      }
    }
  }
}
