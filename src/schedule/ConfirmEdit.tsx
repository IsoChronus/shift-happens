import { Confirmation, LoadError } from "../RecordControls";
import { positionWithSlot } from "../lib/board";
import {
  candidatesMatch,
  type Candidates,
  type Finding,
} from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import { Findings } from "./CandidateAnalysis";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import { confirmedShift, describeShift, type PlanBefore } from "./editSentence";
import type {
  PendingAdd,
  PendingAssign,
  PendingRemove,
} from "./useAssignmentEdits";

/*
 * Undo cannot take back an added or a removed shift, so these two edits still
 * ask first. So does an edit that shows its warnings before the click, when it
 * turns out to have another one. Every other edit is saved at once and told in
 * the result bar.
 */

interface Props {
  plan: PlanBefore;
  /** Whether there are earlier changes that can be undone now. */
  hasUndo: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmAdd({
  pending,
  plan,
  hasUndo,
  ...dialog
}: Props & { pending: PendingAdd }) {
  const { outcome, request } = pending;
  const warnings = outcome.analysis.warnings;
  // The answer that asks first has no one on the shift yet.
  const who = plan.roster.employeeNames.get(request.employee_id ?? "");
  return (
    <Confirmation
      title="Add this shift?"
      tone="warning"
      confirmLabel="Add shift"
      busyLabel="Adding…"
      {...dialog}
    >
      <div className="stack">
        <p>
          <strong>
            {who ? `${who}: ` : "Open shift: "}
            {confirmedShift(outcome.assignment)}
          </strong>
        </p>
        {warnings.length > 0 ? (
          <Findings
            findings={warnings}
            tone="warning"
            employeeNames={plan.roster.employeeNames}
            compact
          />
        ) : (
          <p className="muted">The warnings no longer apply.</p>
        )}
        <p className="notice notice-warn">
          {hasUndo
            ? "Added shifts cannot be undone with Ctrl+Z, and adding clears earlier undo history."
            : "Added shifts cannot be undone with Ctrl+Z (use Remove instead)."}
        </p>
      </div>
    </Confirmation>
  );
}

const anyway = {
  edit: {
    title: "Assign this shift anyway?",
    confirmLabel: "Assign anyway",
    busyLabel: "Assigning…",
  },
  swap: {
    title: "Swap these shifts anyway?",
    confirmLabel: "Swap anyway",
    busyLabel: "Swapping…",
  },
  pair: {
    title: "Move both people anyway?",
    confirmLabel: "Apply both anyway",
    busyLabel: "Applying…",
  },
} as const;

interface MoveRow {
  readonly who: string;
  readonly shift: Assignment;
  readonly detail: string;
}

/** Who gets which shift, structured with time-of-day chips. */
function movesOf({ outcome, ...command }: PendingAssign, plan: PlanBefore) {
  const rowFor = (
    employeeId: string | null | undefined,
    shiftId: string,
    suffix = "",
  ): MoveRow | null => {
    const shift = plan.roster.get(shiftId);
    if (!shift) return null;
    return {
      who: plan.roster.employeeNames.get(employeeId ?? "") ?? "Open shift",
      shift,
      detail: `${confirmedShift(shift)}${suffix}`,
    };
  };
  if (command.kind === "swap") {
    const { first_assignment_id: first, second_assignment_id: second } =
      command.request;
    return [
      rowFor(plan.roster.get(second)?.assigned_employee_id, first),
      rowFor(plan.roster.get(first)?.assigned_employee_id, second),
    ].filter((m): m is MoveRow => m !== null);
  }
  if (command.kind === "pair")
    return [command.request.first, command.request.second]
      .map((leg) => rowFor(leg.employee_id, leg.assignment_id))
      .filter((m): m is MoveRow => m !== null);
  const { action, assignment_id } = command.request;
  if (action.kind === "assign") {
    const row = rowFor(action.employee_id, assignment_id);
    return row ? [row] : [];
  }
  const shift = plan.roster.get(assignment_id) ?? outcome.assignment;
  const holder = shift.assigned_employee_id
    ? plan.roster.employeeNames.get(shift.assigned_employee_id)
    : null;
  return [
    {
      who: "Open shift",
      shift,
      detail: `${confirmedShift(shift)}${holder ? ` (was ${holder})` : ""}`,
    },
  ];
}

function confirmCopy(pending: PendingAssign) {
  if (pending.kind === "edit" && pending.request.action.kind === "open") {
    return {
      title: "Mark this shift open anyway?",
      confirmLabel: "Mark open anyway",
      busyLabel: "Opening…",
    };
  }
  return anyway[pending.kind];
}

export function ConfirmAssign({
  pending,
  plan,
  busy,
  onConfirm,
  onCancel,
}: Omit<Props, "hasUndo"> & { pending: PendingAssign }) {
  return (
    <Confirmation
      {...confirmCopy(pending)}
      tone="warning"
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <div className="stack">
        <ul className="confirm-move-list">
          {movesOf(pending, plan).map((move, index) => (
            <li key={`${index}:${move.shift.id}`} className="confirm-move-row">
              <span
                className={`tod-chip ${timeOfDayClass[timeOfDayOf(move.shift)]}${move.who === "Open shift" ? " is-open" : ""}`}
              >
                {positionWithSlot(move.shift)}
              </span>
              <span className="confirm-move-text">
                <strong>{move.who}</strong> · {move.detail}
              </span>
            </li>
          ))}
        </ul>
        <Findings
          findings={pending.unseen}
          tone="warning"
          employeeNames={plan.roster.employeeNames}
          compact
        />
      </div>
    </Confirmation>
  );
}

export function ConfirmRemove({
  pending,
  plan,
  candidates,
  refresh,
  hasUndo,
  onReload,
  onConfirm,
  ...dialog
}: Omit<Props, "onConfirm"> & {
  pending: PendingRemove;
  plan: PlanBefore & { schedule: Schedule };
  candidates: Candidates | null;
  refresh: number | null;
  onReload: () => void;
  onConfirm: (warnings: readonly Finding[]) => void;
}) {
  const { shift } = pending;
  // The context menu can remove a shift that isn't open in the inspector.
  // In that case ask for just its holder, not the whole staff list.
  const known =
    pending.warnings ??
    (shift.open_shift
      ? []
      : candidates && candidatesMatch(candidates, plan.schedule, shift)
        ? candidates.open.warnings
        : null);
  const check = useAssignmentCandidates(
    plan.schedule,
    known ? null : shift,
    refresh,
    {
      employeeId: shift.assigned_employee_id ?? undefined,
    },
  );
  const warnings = known ?? check.data?.open.warnings;
  return (
    <Confirmation
      title="Remove this added shift?"
      danger
      confirmDisabled={!warnings}
      onConfirm={() => warnings && onConfirm(warnings)}
      confirmLabel="Remove shift"
      busyLabel="Removing…"
      {...dialog}
    >
      <div className="stack">
        <p>
          <strong>{describeShift(shift, plan)}</strong>
        </p>
        {check.error ? (
          <LoadError
            message={check.error}
            disabled={dialog.busy}
            retryLabel={check.outdated ? "Reload schedule" : undefined}
            onRetry={check.outdated ? onReload : check.reload}
          />
        ) : !warnings ? (
          <p className="status-line" role="status">
            Checking hours…
          </p>
        ) : warnings.length ? (
          <Findings
            findings={warnings}
            tone="warning"
            employeeNames={plan.roster.employeeNames}
            compact
          />
        ) : pending.warnings ? (
          <p className="muted">The warnings no longer apply.</p>
        ) : null}
        {!check.error && (
          <p className="notice notice-warn">
            {hasUndo
              ? "Removed shifts cannot be undone with Ctrl+Z, and removing clears earlier undo history."
              : "Removed shifts cannot be undone with Ctrl+Z."}
          </p>
        )}
      </div>
    </Confirmation>
  );
}
