import { useEffect, useMemo, useRef } from "react";
import type { AssignmentIndex } from "../lib/board";
import { rankCandidates } from "../lib/candidateRanking";
import type { Candidates } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import {
  useAssignmentCandidates,
  useRejectedAssignment,
} from "./useAssignmentCandidates";

/** Pass the last complete Issues check to the next view of that shift.
 * A different refresh gets a separate handoff, even at the same revision. */
export function useIssueReview(refresh: number | null) {
  const last = useRef<{ scope: object; data: Candidates } | null>(null);
  useRejectedAssignment((id) => {
    if (last.current?.data.assignment_id === id) last.current = null;
  });
  return useMemo(() => {
    const scope = { refresh };
    return {
      refresh,
      reviewed: () =>
        last.current?.scope === scope ? last.current.data : null,
      remember: (data: Candidates | null) => {
        last.current = data ? { scope, data } : null;
      },
    };
  }, [refresh]);
}
export type IssueReview = ReturnType<typeof useIssueReview>;

/** The same three ready replacements in the board menu and both issue views. */
export function useQuickCovers(
  schedule: Schedule | null | undefined,
  shift: Assignment | null | undefined,
  roster: AssignmentIndex | undefined,
  policy: SchedulingPolicy | undefined,
  refresh: number | null,
  reviewed?: () => Candidates | null,
  remember?: (data: Candidates | null) => void,
) {
  const { data, loading, error, reload, outdated } = useAssignmentCandidates(
    schedule ?? undefined,
    shift,
    roster && policy ? refresh : null,
    reviewed ? { reviewed } : undefined,
  );
  useEffect(() => {
    if (data || outdated) remember?.(data);
  }, [data, outdated, remember]);
  const options = useMemo(() => {
    if (!data || !shift || !roster || !policy) return null;
    return rankCandidates(
      data.candidates.filter(
        (c) => c.employee_id !== shift.assigned_employee_id,
      ),
      shift,
      roster,
      policy,
    )
      .filter((c) => c.tone === "ready" && c.assignable)
      .slice(0, 3);
  }, [data, shift, roster, policy]);
  return { options, loading, error, reload, outdated };
}
