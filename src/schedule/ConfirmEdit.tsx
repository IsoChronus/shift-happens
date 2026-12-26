import { Confirmation, LoadError } from "../RecordControls";
import {
  candidatesMatch,
  type Candidates,
  type Finding,
} from "../lib/scheduleEditor";
import type { Schedule } from "../lib/schedules";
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
          />
        ) : (
          <p className="muted">The warnings no longer apply.</p>
        )}
        <p className="notice notice-warn">
          Undo can’t take an added shift back
          {hasUndo ? ", and earlier changes can’t be undone any more." : "."}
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

/** Who gets which shift, one line for each. */
function movesOf({ outcome, ...command }: PendingAssign, plan: PlanBefore) {
  const line = (employeeId: string | null | undefined, shiftId: string) => {
    const shift = plan.roster.get(shiftId);
    return shift
      ? `${plan.roster.employeeNames.get(employeeId ?? "") ?? "Open"}: ${confirmedShift(shift)}`
      : "";
  };
  if (command.kind === "swap") {
    const { first_assignment_id: first, second_assignment_id: second } =
      command.request;
    return [
      line(plan.roster.get(second)?.assigned_employee_id, first),
      line(plan.roster.get(first)?.assigned_employee_id, second),
    ];
  }
  if (command.kind === "pair")
    return [command.request.first, command.request.second].map((leg) =>
      line(leg.employee_id, leg.assignment_id),
    );
  const { action, assignment_id } = command.request;
  return action.kind === "assign"
    ? [line(action.employee_id, assignment_id)]
    : [confirmedShift(plan.roster.get(assignment_id) ?? outcome.assignment)];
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
        <div>
          {movesOf(pending, plan).map((move) => (
            <p key={move}>
              <strong>{move}</strong>
            </p>
          ))}
        </div>
        <p>Review these warnings before saving.</p>
        <Findings
          findings={pending.unseen}
          tone="warning"
          employeeNames={plan.roster.employeeNames}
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
          <p role="status">Checking hours…</p>
        ) : warnings.length ? (
          <Findings
            findings={warnings}
            tone="warning"
            employeeNames={plan.roster.employeeNames}
          />
        ) : pending.warnings ? (
          <p>The warnings no longer apply.</p>
        ) : null}
        <p className="notice notice-warn">
          Undo can’t bring it back
          {hasUndo ? ", and earlier changes can’t be undone any more." : "."}
        </p>
      </div>
    </Confirmation>
  );
}
