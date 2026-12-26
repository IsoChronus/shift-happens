import { useMemo } from "react";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import {
  affectedShifts,
  listSchedulingPto,
  type AffectedShift,
  type PtoData,
  type PtoEntry,
} from "../lib/availabilityPto";
import type { AssignmentIndex } from "../lib/board";
import { rankCandidates, type RankedCandidate } from "../lib/candidateRanking";
import { readCommandResult } from "../lib/ipc";
import type { Candidate } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { useAssignmentCandidates } from "../schedule/useAssignmentCandidates";
import type { Days } from "./dates";
import type { Action, Reading } from "./resolve";

/** What the app says about a typed change before it is saved. */

type OffAction = Extract<Action, { kind: "off" }>;
/** What a time off entry does to the shifts under it. */
export interface TimeOffCheck {
  /** Shifts here that it opens. */
  readonly opens: readonly Assignment[];
  /** Locked shifts here. They stay with the person. */
  readonly locked: readonly Assignment[];
  /** Shifts in other schedules, which this one cannot change. */
  readonly elsewhere: readonly AffectedShift[];
  /** Approved whole days off that are already in these days. */
  readonly approved: readonly PtoEntry[];
  /** Dates alone cannot distinguish two requests with the same span. */
  readonly exactRequest: PtoEntry | "ambiguous" | null;
  /** Other whole-day requests that overlap these dates. */
  readonly otherRequests: readonly PtoEntry[];
}
export interface ChangeCheck {
  readonly isChecking: boolean;
  readonly error: string;
  /** For an assignment: the person who was typed. */
  readonly person: RankedCandidate | null;
  /** For a shift without a name: everyone, best choice first. */
  readonly ranked: readonly RankedCandidate[] | null;
  readonly timeOff: TimeOffCheck | null;
  /** For a swap: both people, each with the shift they would get. */
  readonly swap: readonly RankedCandidate[] | null;
}

export const wholeDaysOff = (id: string, { first, last }: Days): PtoData => ({
  employee_id: id,
  start_date: first,
  end_date: last,
  is_full_day: true,
  start_time: null,
  end_time: null,
  active_status: "active",
  notes: null,
  status: "approved",
});

/** Time off counts for every schedule, so the server looks in all of them. */
async function readTimeOff(action: OffAction) {
  const [entries, shifts] = await Promise.all([
    listSchedulingPto({
      employee_id: action.id,
      filter: "active",
      start_date: action.first,
      end_date: action.last,
      omit_notes: true,
    }),
    affectedShifts(wholeDaysOff(action.id, action)),
  ]);
  const approved: PtoEntry[] = [];
  const otherRequests: PtoEntry[] = [];
  let exactRequest: TimeOffCheck["exactRequest"] = null;
  for (const entry of readCommandResult(entries)) {
    if (!entry.is_full_day) continue;
    if (entry.status === "approved") approved.push(entry);
    else if (
      entry.start_date === action.first &&
      entry.end_date === action.last
    )
      exactRequest = exactRequest ? "ambiguous" : entry;
    else otherRequests.push(entry);
  }
  return { shifts, approved, exactRequest, otherRequests };
}

/** Shift-intrinsic warnings kept verbatim during a swap. Hours, overtime,
 * maximum, and minimum warnings are recomputed below from net paid minutes. */
const ABOUT_THE_SHIFT: ReadonlySet<string> = new Set([
  "requested_pto_overlap",
  "weekday_availability_missing",
  "holiday_group_mismatch",
  "weekend_off_rotation",
  "preferred_time_mismatch",
  "preferred_availability_not_met",
  "incomplete_data",
]);

/** Whoever holds `given` in place of `target`'s holder. */
function traded(
  candidates: readonly Candidate[],
  target: Assignment,
  given: Assignment,
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
) {
  const id = given.assigned_employee_id;
  const candidate = candidates.find((one) => one.employee_id === id);
  if (!id || !candidate) return null;
  const others = (roster.byPerson.get(id) ?? []).filter(
    (row) => row.id !== given.id,
  );
  const givenPaid = given.shift_paid_minutes_snapshot;
  const targetPaid = target.shift_paid_minutes_snapshot;
  const weeklyBefore = Math.max(
    0,
    candidate.weekly_paid_minutes - candidate.added_paid_minutes,
  );
  const netWeeklyPaid = Math.max(0, weeklyBefore - givenPaid + targetPaid);
  const netDelta = targetPaid - givenPaid;
  const netWeeklyOvertime = Math.max(
    0,
    netWeeklyPaid - policy.weeklyOvertimeThresholdMinutes,
  );
  const warnings = candidate.warnings.filter(({ code }) =>
    ABOUT_THE_SHIFT.has(code),
  );
  if (netWeeklyOvertime > 0) {
    const existingOt = candidate.warnings.find(
      ({ code }) => code === "projected_overtime",
    );
    warnings.push(
      existingOt ?? {
        code: "projected_overtime",
        warning_id: "",
        context: {},
        source_ids: [],
        omitted_source_id_count: 0,
      },
    );
  }
  const existingMax = candidate.warnings.find(
    ({ code }) => code === "maximum_paid_minutes_exceeded",
  );
  if (existingMax) {
    const afterPaid = Number(existingMax.context.after_paid_minutes ?? 0);
    const maxPaid = Number(existingMax.context.maximum_paid_minutes ?? 0);
    const netAfterMax = Math.max(0, afterPaid - givenPaid);
    if (maxPaid > 0 && netAfterMax > maxPaid) {
      warnings.push({
        ...existingMax,
        context: {
          ...existingMax.context,
          after_paid_minutes: netAfterMax,
        },
      });
    }
  }
  let adjustedMinimum = candidate.minimum;
  if (
    candidate.minimum?.complete &&
    candidate.minimum.metric === "paid_minutes" &&
    candidate.minimum.required !== null
  ) {
    const netMinAfter = Math.max(
      0,
      candidate.minimum.before - givenPaid + targetPaid,
    );
    const netShortfall = Math.max(0, candidate.minimum.required - netMinAfter);
    adjustedMinimum = {
      ...candidate.minimum,
      after: netMinAfter,
      shortfall_after: netShortfall,
    };
    if (netShortfall > candidate.minimum.shortfall_before) {
      warnings.push({
        code: "employee_minimum_shortfall_worsened",
        warning_id: "",
        context: {
          required: candidate.minimum.required,
          after: netMinAfter,
        },
        source_ids: [],
        omitted_source_id_count: 0,
      });
    }
  }
  const [person] = rankCandidates(
    [
      {
        ...candidate,
        warnings,
        weekly_paid_minutes: netWeeklyPaid,
        weekly_overtime_minutes: netWeeklyOvertime,
        added_paid_minutes: Math.max(0, netDelta),
        minimum: adjustedMinimum,
      },
    ],
    target,
    { ...roster, byPerson: new Map([[id, others]]) },
    policy,
  );
  return person ?? null;
}

export function useChangeCheck(
  { action, rank }: Reading,
  schedule: Schedule,
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
  /** Null while what decides who can work is being read again. */
  refresh: number | null,
  /** Only current openings with complete, revision-matched decisions. */
  examples: ReadonlyMap<string, RankedCandidate>,
): ChangeCheck {
  const off = action?.kind === "off" ? action : null;
  const swap = action?.kind === "swap" ? action : null;
  const assign = action?.kind === "assign" ? action : null;
  const target = assign?.row ?? rank?.row ?? swap?.first ?? null;
  const other = swap?.second ?? null;
  const example =
    refresh !== null && assign?.from === null
      ? examples.get(assign.row.id)
      : null;
  const checked = example && example.employeeId === assign?.id ? example : null;

  // Only a shift lookup without a name needs the whole candidate list.
  const read = useAssignmentCandidates(
    schedule,
    checked ? null : target,
    refresh,
    { employeeId: assign?.id ?? other?.assigned_employee_id ?? undefined },
  );
  const otherRead = useAssignmentCandidates(schedule, other, refresh, {
    employeeId: swap?.first.assigned_employee_id ?? undefined,
  });
  const timeOffRead = useAsyncQuery(
    off && refresh !== null
      ? JSON.stringify([
          off.id,
          off.first,
          off.last,
          schedule.revision,
          refresh,
        ])
      : null,
    () => readTimeOff(off!),
    // A day is typed one digit at a time.
    150,
  );

  const candidates = read.data?.candidates;
  const ranked = useMemo(
    () =>
      candidates && target && !swap
        ? rankCandidates(
            candidates.filter(
              (one) => one.employee_id !== target.assigned_employee_id,
            ),
            target,
            roster,
            policy,
          )
        : null,
    [candidates, target, swap, roster, policy],
  );
  const otherCandidates = otherRead.data?.candidates;
  const both = useMemo(() => {
    if (!swap || !candidates || !otherCandidates) return null;
    const { first, second } = swap;
    const people = [
      traded(otherCandidates, second, first, roster, policy),
      traded(candidates, first, second, roster, policy),
    ];
    return people.flatMap((person) => person ?? []);
  }, [swap, candidates, otherCandidates, roster, policy]);

  const found = timeOffRead.currentData;
  const timeOff = useMemo<TimeOffCheck | null>(() => {
    if (!found) return null;
    const { shifts, approved, exactRequest, otherRequests } = found;
    const here = shifts.flatMap(
      ({ id, schedule_id }) =>
        (schedule_id === schedule.id && roster.get(id)) || [],
    );
    return {
      opens: here.filter((row) => !row.locked),
      locked: here.filter((row) => row.locked),
      elsewhere: shifts.filter((row) => row.schedule_id !== schedule.id),
      approved,
      exactRequest,
      otherRequests,
    };
  }, [found, schedule.id, roster]);

  const isChecking =
    (refresh === null && (target !== null || off !== null)) ||
    read.loading ||
    otherRead.loading ||
    timeOffRead.loading;
  const error = read.error || otherRead.error || timeOffRead.error;
  const person = assign
    ? (checked ?? ranked?.find((one) => one.employeeId === assign.id) ?? null)
    : null;
  return useMemo(
    () => ({
      isChecking,
      error,
      person,
      ranked: rank ? ranked : null,
      timeOff,
      swap: both,
    }),
    [isChecking, error, person, rank, ranked, timeOff, both],
  );
}
