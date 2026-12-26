import { useEffect, useEffectEvent, useMemo } from "react";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { onAppEvent } from "../lib/appEvents";
import { readCommandResult } from "../lib/ipc";
import {
  candidatesMatch,
  getCandidates,
  type Candidates,
} from "../lib/scheduleEditor";
import {
  needsScheduleReload,
  type Assignment,
  type Schedule,
} from "../lib/schedules";

/** A different writer may change eligibility without advancing the schedule.
 * Only refresh suggestions that included the rejected shift. */
export function useRejectedAssignment(recheck: (id: string) => void) {
  const rejected = useEffectEvent(recheck);
  useEffect(() => onAppEvent("assignment-rejected", (id) => rejected(id)), []);
}

// Availability, PTO and employee edits can change eligibility without changing
// either revision. Suspend reads while the workspace refreshes those inputs.
export function useAssignmentCandidates(
  schedule: Schedule | undefined,
  shift: Assignment | null | undefined,
  refresh: number | null,
  options?: {
    reviewed?: () => Candidates | null;
    employeeId?: string | undefined;
    /** Last revision that could have changed eligibility. */
    staffingRevision?: number | undefined;
  },
) {
  const employeeId = options?.employeeId;
  const key =
    refresh !== null &&
    schedule?.status === "draft" &&
    !schedule.archived_at &&
    shift &&
    !shift.locked
      ? JSON.stringify([
          schedule.id,
          options?.staffingRevision ?? [schedule.revision, shift.revision],
          shift.id,
          employeeId,
          refresh,
        ])
      : null;
  const query = useAsyncQuery(key, async () => {
    const assignee = shift!.assigned_employee_id;
    // Board actions and Issues can share a full check for this shift.
    // The workspace retires it when rule inputs refresh.
    const current = employeeId ? null : options?.reviewed?.();
    const read =
      current && candidatesMatch(current, schedule, shift)
        ? current
        : readCommandResult(
            await getCandidates(schedule!.id, shift!.id, employeeId),
          );
    return {
      read,
      assignee,
      employeeId,
      scheduleRevision: schedule!.revision,
      shiftRevision: shift!.revision,
    };
  });
  useRejectedAssignment((id) => {
    if (key && shift?.id === id) query.reload();
  });
  // useAsyncQuery retains previous results while reloading and on errors.
  // A previous eligibility decision must never be offered for a new shift.
  const result = query.currentData;
  const data = useMemo(() => {
    if (!result) return null;
    const { read } = result;
    // Local notes and schedule names can advance revisions under the same key.
    // The read may have finished on either side of a save. Keep mismatches
    // outside those known revisions for the stale check below.
    if (
      !schedule ||
      !shift ||
      read.schedule_revision < result.scheduleRevision ||
      read.schedule_revision >= schedule.revision ||
      read.assignment_revision < result.shiftRevision ||
      read.assignment_revision > shift.revision
    )
      return read;
    return {
      ...read,
      schedule_revision: schedule.revision,
      assignment_revision: shift.revision,
    };
  }, [result, schedule, shift]);
  if (data && !candidatesMatch(data, schedule, shift)) {
    return {
      data: null,
      previous: null,
      loading: false,
      reload: query.reload,
      outdated: true,
      error:
        "This schedule changed while checking candidates. Reload the schedule.",
    };
  }
  // An unrelated save can reread the same shift. Its last read
  // may stay on screen meanwhile, but nothing in it can be chosen.
  const last = query.loading ? query.data : null;
  const previous =
    last &&
    last.read.schedule_id === schedule?.id &&
    last.read.assignment_id === shift?.id &&
    last.employeeId === employeeId &&
    last.assignee === shift.assigned_employee_id
      ? last.read
      : null;
  return {
    data,
    previous,
    loading: query.loading,
    error: query.error,
    outdated: needsScheduleReload(query.errorCode),
    reload: query.reload,
  };
}
