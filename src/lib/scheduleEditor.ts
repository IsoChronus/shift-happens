import { emitAppEvent } from "./appEvents";
import { desktopInvoke } from "./ipc";
import type { Assignment, Schedule } from "./schedules";
export type EditorAction =
  | { readonly kind: "assign"; readonly employee_id: string }
  | { readonly kind: "open" }
  | { readonly kind: "note"; readonly notes: string | null }
  | { readonly kind: "lock" }
  | { readonly kind: "unlock" };
export type Direction = "undo" | "redo";
/** Swap previews describe each person's warnings before the pair has IDs. */
export interface SwapWarning {
  readonly employee_id: string;
  readonly code: string;
}
export interface Finding {
  readonly code: string;
  readonly warning_id: string;
  readonly context: Readonly<Record<string, unknown>>;
  readonly source_ids: readonly string[];
  readonly omitted_source_id_count: number;
}
export interface Projection {
  readonly employee_id: string;
  readonly metric: "paid_minutes" | "assignment_count";
  readonly period_start: string;
  readonly period_end_exclusive: string;
  readonly complete: boolean;
  readonly before: number;
  readonly after: number;
  readonly required: number | null;
  readonly shortfall_before: number;
  readonly shortfall_after: number;
}
export interface Analysis {
  readonly status: "eligible" | "blocked" | "requires_confirmation";
  readonly blockers: readonly Finding[];
  readonly warnings: readonly Finding[];
  readonly projected_paid_minutes: number;
  readonly projected_assignment_count: number;
  readonly weekly_paid_minutes: number;
  readonly weekly_overtime_minutes: number;
  /** Paid minutes the shift adds, after time shared with the person's other shifts. */
  readonly added_paid_minutes: number;
  readonly workweek_start: string | null;
  readonly workweek_end_exclusive: string | null;
  readonly workweek_complete: boolean;
  readonly source_paid_minutes: number | null;
  readonly source_assignment_count: number | null;
  readonly minimum: Projection | null;
  readonly source_minimum: Projection | null;
  /** A rule that would currently prevent restoring the previous assignment. */
  readonly undo_blocker?: string;
}
export interface Candidate extends Analysis {
  readonly employee_id: string;
  readonly display_name: string;
  readonly details_deferred: boolean;
}
export interface Candidates {
  readonly schedule_id: string;
  readonly assignment_id: string;
  readonly assignment_revision: number;
  readonly schedule_revision: number;
  readonly setting_revisions: Readonly<Record<string, number>>;
  readonly candidates: readonly Candidate[];
  readonly open: Analysis;
}
type EditorActionKind =
  EditorAction["kind"] | "swap" | "assign_pair" | "rebuild";
/** The original name on an assignment, even when that side is undone. */
export interface HistoryPerson {
  readonly assigned_employee_id: string;
  readonly employee_display_name_snapshot: string;
  readonly employee_first_name_snapshot: string;
  readonly employee_last_name_snapshot: string;
}
interface HistorySlot {
  readonly assignment_id: string;
}
export interface Head {
  readonly entry_id: string;
  readonly locking_ids: readonly string[];
  readonly assignment_id: string;
  readonly direction: Direction;
  readonly expected_assignment_revision: number;
  readonly expected_schedule_revision: number;
  readonly action: EditorActionKind;
  readonly secondary_assignment_id: string | null;
  readonly expected_secondary_assignment_revision: number | null;
  readonly summary:
    string | readonly (string | HistoryPerson | HistorySlot)[] | null;
}
export interface HistoryState<H extends Head = Head> {
  readonly undo: H | null;
  readonly redo: H | null;
  /** The retained starting state followed by each edit in order. */
  readonly step_ids: readonly string[];
  readonly undo_count: number;
  readonly redo_count: number;
  readonly unavailable: boolean;
}
/** Both shift and employee names have been resolved against the open plan. */
export type BoardHistory = HistoryState<
  Head & { readonly summary: string | null }
>;
export interface CallOffWindow {
  readonly employee_id: string;
  readonly start: string;
  readonly end: string;
}
export interface ActionRequest {
  readonly call_off?: CallOffWindow | undefined;
  readonly schedule_id: string;
  readonly assignment_id: string;
  readonly expected_assignment_revision: number;
  readonly expected_schedule_revision: number;
  readonly action: EditorAction;
  /** The other selected shifts when locking or unlocking a group. */
  readonly other_lock_revisions?: Readonly<Record<string, number>>;
  readonly acknowledged_warning_ids: readonly string[] | null;
}
export interface SwapRequest {
  readonly schedule_id: string;
  readonly first_assignment_id: string;
  readonly second_assignment_id: string;
  readonly expected_first_assignment_revision: number;
  readonly expected_second_assignment_revision: number;
  readonly expected_schedule_revision: number;
  readonly acknowledged_warning_ids: readonly string[] | null;
}
export interface PairLeg {
  readonly assignment_id: string;
  readonly expected_assignment_revision: number;
  readonly employee_id: string;
}
/** Assigns two shifts as one change: one confirmation, one undo. */
export interface PairRequest {
  readonly call_off?: CallOffWindow | undefined;
  readonly schedule_id: string;
  readonly expected_schedule_revision: number;
  readonly first: PairLeg;
  readonly second: PairLeg;
  readonly acknowledged_warning_ids: readonly string[] | null;
}
export interface ReplayRequest extends Omit<
  Head,
  "action" | "summary" | "locking_ids"
> {
  readonly schedule_id: string;
  readonly acknowledged_warning_ids: readonly string[] | null;
}
type LockUpdate = Pick<
  Assignment,
  "id" | "locked" | "manually_edited" | "revision" | "updated_at"
>;

export interface EditorOutcome {
  readonly schedule: Schedule;
  readonly assignment: Omit<Assignment, "operational_day_label">;
  readonly secondary_assignment: Omit<
    Assignment,
    "operational_day_label"
  > | null;
  readonly other_locks?: readonly LockUpdate[];
  readonly history: HistoryState;
  readonly analysis: Analysis;
  readonly action: EditorAction | null;
  readonly replay: {
    readonly entry_id: string;
    readonly direction: Direction;
    readonly target_employee_id: string | null;
    readonly target_open: boolean;
    readonly expected_assignment_revision: number;
    readonly expected_schedule_revision: number;
    readonly secondary_assignment_id: string | null;
    readonly expected_secondary_assignment_revision: number | null;
    /** Null unless this was a step through a rebuild. */
    readonly rebuild: {
      /** The other shifts put back. */
      readonly other_assignments: readonly Omit<
        Assignment,
        "operational_day_label"
      >[];
      /** Shifts now open because their person is archived or deleted. */
      readonly left_open_count: number;
      /** Shifts put back that break a rule by now; see `exclusionLabels`. */
      readonly problems: readonly {
        readonly assignment_id: string;
        readonly inactive: boolean;
        readonly exclusions: readonly string[];
      }[];
    } | null;
  } | null;
}
export type SavedRow = EditorOutcome["assignment"] | LockUpdate;

/** The primary shift and every other change committed in the same revision. */
export function savedRows(outcome: EditorOutcome): readonly SavedRow[] {
  return [
    outcome.assignment,
    ...(outcome.secondary_assignment ? [outcome.secondary_assignment] : []),
    ...(outcome.other_locks ?? []),
    ...(outcome.replay?.rebuild?.other_assignments ?? []),
  ];
}

/** A candidate read runs in its own transaction, possibly after a newer edit. */
export function candidatesMatch(
  data: Candidates,
  schedule: Schedule | undefined,
  shift: Assignment | null | undefined,
) {
  return (
    data.schedule_id === schedule?.id &&
    data.schedule_revision === schedule.revision &&
    data.assignment_id === shift?.id &&
    data.assignment_revision === shift.revision
  );
}

export const getCandidates = (
  scheduleId: string,
  assignmentId: string,
  employeeId?: string,
) =>
  desktopInvoke<Candidates>("get_assignment_candidates", {
    request: {
      schedule_id: scheduleId,
      assignment_id: assignmentId,
      employee_id: employeeId,
    },
  });
export const getOpenCandidates = (
  schedule: Pick<Schedule, "id" | "revision">,
  assignmentIds: readonly string[],
) =>
  desktopInvoke<readonly Candidates[]>("get_open_shift_candidates", {
    request: {
      schedule_id: schedule.id,
      expected_revision: schedule.revision,
      assignment_ids: assignmentIds,
    },
  });
/** Shifts the current holder cannot take, keyed by the other assignment ID. */
export const getSwapTargetBlockers = (read: Candidates) =>
  desktopInvoke<Readonly<Record<string, string>>>("get_swap_target_blockers", {
    request: {
      schedule_id: read.schedule_id,
      expected_revision: read.schedule_revision,
      assignment_id: read.assignment_id,
    },
  });
export const getHistory = (scheduleId: string) =>
  desktopInvoke<HistoryState & { readonly schedule: Schedule }>(
    "get_editor_history",
    {
      request: { schedule_id: scheduleId },
    },
  );
/** The kind of edit that was saved, or that Undo or Redo stepped through. */
export function savedKind({
  action,
  replay,
  history,
}: EditorOutcome): EditorActionKind | undefined {
  if (!replay) return action?.kind;
  // The entry just applied is at the head of the opposite stack.
  const head = replay.direction === "undo" ? history.redo : history.undo;
  return head?.entry_id === replay.entry_id ? head.action : undefined;
}
// Validation reads assignments for one schedule. A call-off also writes
// availability shared by every schedule, so its callers omit this shortcut.
function otherSchedules({ schedule: { id } }: Pick<EditorOutcome, "schedule">) {
  return { findings: (scheduleId: string) => scheduleId !== id };
}
// Notes and locks do not affect staffing or rule inputs.
function unchangedByEdit(outcome: EditorOutcome) {
  const kind = savedKind(outcome);
  return kind === "note" || kind === "lock" || kind === "unlock"
    ? { findings: true }
    : otherSchedules(outcome);
}

export const restoreDraftSnapshot = (request: {
  schedule_id: string;
  expected_schedule_revision: number;
  assignments: Readonly<Record<string, string | null>>;
}) =>
  desktopInvoke<{ applied: number; skipped: number; history: HistoryState }>(
    "restore_draft_snapshot",
    { request },
  );

export async function editAssignment(request: ActionRequest) {
  const result = await desktopInvoke<EditorOutcome>(
    "edit_schedule_assignment",
    { request },
    request.call_off ? undefined : unchangedByEdit,
  );
  if (request.action.kind === "assign" && "error" in result)
    emitAppEvent("assignment-rejected", request.assignment_id);
  return result;
}
export const swapAssignments = (request: SwapRequest) =>
  desktopInvoke<EditorOutcome>(
    "swap_schedule_assignments",
    { request },
    otherSchedules,
  );
export const assignPair = (request: PairRequest) =>
  desktopInvoke<EditorOutcome>(
    "edit_schedule_assignment_pair",
    { request },
    request.call_off ? undefined : otherSchedules,
  );
export const replayAssignment = (request: ReplayRequest) =>
  desktopInvoke<EditorOutcome>(
    "replay_schedule_assignment",
    { request },
    unchangedByEdit,
  );
export interface AddShiftRequest {
  readonly schedule_id: string;
  readonly expected_schedule_revision: number;
  /** A new lowercase UUID. Resending it after warnings keeps their IDs. */
  readonly assignment_id: string;
  readonly schedule_date: string;
  readonly shift_position_id: string;
  readonly shift_template_id: string;
  /** The whole shift falls on the day after `schedule_date`. */
  readonly starts_next_day: boolean;
  readonly employee_id: string | null;
  readonly acknowledged_warning_ids: readonly string[] | null;
}
export interface RemovedShift {
  readonly schedule: Schedule;
  readonly assignment_id: string;
  readonly history: HistoryState;
  readonly pay_warnings: readonly Finding[];
}
export const addShift = (request: AddShiftRequest) =>
  desktopInvoke<EditorOutcome>("add_schedule_shift", { request });
export const removeShift = (request: {
  readonly schedule_id: string;
  readonly expected_schedule_revision: number;
  readonly assignment_id: string;
  readonly expected_assignment_revision: number;
  readonly acknowledged_warning_ids: readonly string[];
}) => desktopInvoke<RemovedShift>("remove_schedule_shift", { request });
