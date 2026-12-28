import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { batchEditApplies } from "../lib/board";
import { describeError } from "../lib/errors";
import {
  unreachableResult,
  type AppError,
  type CommandResult,
} from "../lib/ipc";
import { errorText, type Feedback } from "../lib/recordFeedback";
import {
  addShift,
  assignPair,
  editAssignment,
  removeShift,
  replayAssignment,
  swapAssignments,
  type ActionRequest,
  type CallOffWindow,
  type AddShiftRequest,
  type Direction,
  type EditorAction,
  type EditorOutcome,
  type Head,
  type HistoryState,
  type PairRequest,
  type RemovedShift,
  type ReplayRequest,
  type SwapRequest,
  type SwapWarning,
} from "../lib/scheduleEditor";
import { rememberChange, rememberRemoval } from "../lib/recentChanges";
import {
  needsScheduleReload,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { notesError, plural } from "../lib/text";
import {
  changedIds,
  describeBatch,
  describeBlocked,
  describeEdit,
  describeShift,
  describeUndoBlock,
  type PlanBefore,
  type SavedEdit,
} from "./editSentence";
import type { RunOperation, IsCurrent } from "./useWorkspaceOperation";
import type { DominoChain } from "./dominoSwap";

export type EditCommand =
  | {
      kind: "edit";
      /** Who had the shift before this edit. */
      previousId: string | null;
      request: Omit<ActionRequest, "acknowledged_warning_ids">;
    }
  | { kind: "swap"; request: Omit<SwapRequest, "acknowledged_warning_ids"> }
  | { kind: "pair"; request: Omit<PairRequest, "acknowledged_warning_ids"> }
  | {
      kind: "replay";
      request: Omit<ReplayRequest, "acknowledged_warning_ids">;
    }
  | { kind: "add"; request: Omit<AddShiftRequest, "acknowledged_warning_ids"> };
/** Undo cannot take an added shift back, so its warnings are asked about first. */
export type PendingAdd = Extract<EditCommand, { kind: "add" }> & {
  outcome: EditorOutcome;
};
/** Keep any updated pay warnings returned by the removal transaction. */
export interface PendingRemove {
  kind: "remove";
  shift: Assignment;
  warnings?: RemovedShift["pay_warnings"];
}
/** An assignment, a swap or a move of two people with a warning that was not
 * shown before the click. */
export type PendingAssign = Extract<
  EditCommand,
  { kind: "edit" | "swap" | "pair" }
> & {
  outcome: EditorOutcome;
  /** The warnings to ask about: the ones that were not shown. */
  unseen: EditorOutcome["analysis"]["warnings"];
  /** Go to the next shift once it is saved. */
  advance: boolean;
};
/** A save that changes rows already on the board. */
export type RowEditCommand = Exclude<EditCommand, { kind: "add" }>;

export interface EditFeedback extends Feedback {
  /** The write succeeded but a pending leave would hide a new warning. */
  needsAttention?: boolean;
  /** What the tool in use does next. It is not part of what was saved. */
  then?: string;
  /** How many steps Undo takes back for what the message reports. */
  undoSteps?: number;
  /** The message is about a shift note, which saves by itself. */
  note?: boolean;
}

export interface BatchEditResult {
  readonly status: "completed" | "partial" | "failed" | "blocked";
  readonly committedIds: ReadonlySet<string>;
}

export function isNoteEdit(command: EditCommand) {
  return command.kind === "edit" && command.request.action.kind === "note";
}

// A second try repeats the exact request, including the original revisions.
function request(
  command: EditCommand,
  acknowledged_warning_ids: readonly string[] | null,
) {
  switch (command.kind) {
    case "edit":
      return editAssignment({ ...command.request, acknowledged_warning_ids });
    case "swap":
      return swapAssignments({ ...command.request, acknowledged_warning_ids });
    case "pair":
      return assignPair({ ...command.request, acknowledged_warning_ids });
    case "replay":
      return replayAssignment({ ...command.request, acknowledged_warning_ids });
    case "add":
      return addShift({ ...command.request, acknowledged_warning_ids });
  }
}

/** Every saved edit passes here, so the Inbox can show where work stopped. */
export async function sendEdit(
  command: EditCommand,
  ids: readonly string[] | null,
) {
  const result = await request(command, ids);
  rememberChange(command, result);
  return result;
}

type ShownWarnings = readonly string[] | readonly SwapWarning[];

const warningIds = (shown: ShownWarnings | null) =>
  shown && shown.filter((w): w is string => typeof w === "string");

/** A swap preview for one person cannot acknowledge the other person's warning. */
const unseenOf = (outcome: EditorOutcome, shown: ShownWarnings) =>
  outcome.analysis.warnings.filter(
    (w) =>
      !shown.some((seen) =>
        typeof seen === "string"
          ? seen === w.warning_id
          : seen.employee_id === w.context.employee_id && seen.code === w.code,
      ),
  );

/**
 * Saves an edit that Undo can take back. Its warnings are told afterwards, in
 * the result bar, so they are accepted here. They can change between two tries
 * when something else was saved in the meantime. With `shown`, the warnings
 * the user has seen, any other one is left to ask about.
 */
async function saveNow(
  command: RowEditCommand,
  shown: ShownWarnings | null = null,
) {
  let result = await sendEdit(command, warningIds(shown));
  for (let tries = 0; tries < 3; tries++) {
    if (result.status !== "requires_confirmation") break;
    // After submitting the server's exact IDs, any further change needs review.
    if (shown && (tries > 0 || unseenOf(result.data, shown).length > 0)) break;
    const ids = result.data.analysis.warnings.map((w) => w.warning_id);
    result = await sendEdit(command, ids);
  }
  return result;
}

function replayOf(scheduleId: string, head: Head) {
  const {
    action: _action,
    summary: _summary,
    locking_ids: _locking,
    ...request
  } = head;
  void _locking;
  void _action;
  void _summary;
  return { schedule_id: scheduleId, ...request };
}

const warningTexts = (result: CommandResult<unknown>) =>
  "warnings" in result ? (result.warnings ?? []).map((w) => w.message) : [];

function rebuildNeedsReview(outcome: EditorOutcome) {
  const rebuild = outcome.replay?.rebuild;
  return Boolean(rebuild?.left_open_count || rebuild?.problems.length);
}

// A later step can resolve an earlier conflict. Flag warnings encountered
// along the way without claiming they still apply to the final roster.
function replayNotice(saved: readonly SavedEdit[]) {
  const last = saved.at(-1);
  if (last?.command.kind !== "replay") return "";
  // Only the last completed Redo is the next Undo, including when a later
  // step in the jump was blocked.
  const blocker =
    last.command.request.direction === "redo" &&
    last.outcome.analysis.undo_blocker;
  const warned = saved.some(
    ({ outcome }) =>
      outcome.analysis.warnings.length || rebuildNeedsReview(outcome),
  );
  const notice = warned
    ? " Some steps had warnings. Review the schedule for current issues."
    : "";
  return blocker ? `${notice} ${describeUndoBlock(blocker)}` : notice;
}

export function useAssignmentEdits({
  plan,
  noteDrafts,
  runOperation,
  setFeedback,
  onSaved,
  onChanged,
  onChainSaved,
  onRemoved,
  onAdvance,
  onOutdated,
}: {
  /** The plan as it is on the board, before the next edit. */
  plan: (PlanBefore & { schedule: Schedule; history: HistoryState }) | null;
  noteDrafts?: ReadonlyMap<string, string>;
  runOperation: RunOperation;
  setFeedback: Dispatch<SetStateAction<EditFeedback | null>>;
  onSaved: (command: EditCommand, data: EditorOutcome) => void;
  /** The shifts the last edit changed, for their outline on the board. */
  onChanged: (ids: ReadonlySet<string>) => void;
  /** Draw the saved rows together, including any saved before a failure. */
  onChainSaved: (saved: readonly SavedEdit[]) => void;
  onRemoved: (data: RemovedShift) => void;
  onAdvance: (isCurrent: IsCurrent) => Promise<void>;
  onOutdated: () => void;
}) {
  const schedule = plan?.schedule;
  const [pending, setPending] = useState<
    PendingAdd | PendingAssign | PendingRemove | null
  >(null);
  const cancelPending = useCallback(() => setPending(null), []);
  // The shift whose note is being saved now.
  const savingNote = useRef<string | null>(null);
  const [noteSaving, setNoteSaving] = useState(false);
  // Another keystroke or a blur cannot make a rejected revision current.
  const [rejectedNoteRevision, setRejectedNoteRevision] = useState<
    number | null
  >(null);
  // The text of each note that could not be saved, by shift. The message about
  // it can be put away while the note is still not saved.
  const [failedNotes, setFailedNotes] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  function markNote(command: EditCommand, isSaved: boolean) {
    if (command.kind !== "edit") return;
    const { assignment_id, action } = command.request;
    if (action.kind !== "note") return;
    setFailedNotes((previous) => {
      const next = new Map(previous);
      if (isSaved) next.delete(assignment_id);
      else next.set(assignment_id, action.notes ?? "");
      return next;
    });
  }

  // Locking prevents a note from saving. Removing the shift loses it entirely.
  function noteBlocker(
    ids: readonly string[],
    action: "locked" | "removed" = "locked",
  ) {
    if (!noteDrafts?.size || !plan) return null;
    const id = ids.find((id) => noteDrafts.has(id));
    const item = id && plan.roster.get(id);
    if (!item) return null;
    const note = `The note on ${describeShift(item, plan)}`;
    return notesError(noteDrafts.get(item.id) ?? "")
      ? `Nothing was ${action}. ${note} cannot be saved. Correct it first.`
      : `Nothing was ${action}. ${note} isn’t saved yet. Try again once it saves.`;
  }
  function blockedByNote(
    ids: readonly string[],
    action: "locked" | "removed" = "locked",
  ) {
    const message = noteBlocker(ids, action);
    if (!message) return false;
    setFeedback((previous) => ({
      stale: false,
      // If saving failed, keep offering the reload the note needs.
      ...(previous?.note ? previous : null),
      message,
      failed: true,
      note: true,
    }));
    return true;
  }
  function editError(error: AppError, command: EditCommand) {
    return error.code === "employee_ineligible" && plan
      ? describeBlocked(command, error.context.dependency_ids ?? [], plan)
      : describeError(error);
  }

  function outcome(
    result: CommandResult<EditorOutcome>,
    command: EditCommand,
    /** The warnings shown before it was saved, so another one asks. */
    shown: ShownWarnings | null = null,
    advance = false,
  ) {
    switch (result.status) {
      case "success":
      case "no_change": {
        cancelPending();
        const made = result.status === "success" && plan;
        const absence =
          "call_off" in command.request && command.request.call_off;
        const undoable =
          command.kind !== "add" &&
          !(command.kind === "replay" && command.request.direction === "undo");
        const blocker = undoable && result.data.analysis.undo_blocker;
        const warnings = warningTexts(result);
        const saved: EditFeedback = {
          message: made
            ? [
                describeEdit(command, result.data, plan),
                ...(absence
                  ? [
                      blocker
                        ? "Sick time off is approved."
                        : "Sick time off is approved. Undo leaves the absence in place.",
                    ]
                  : []),
                ...(blocker ? [describeUndoBlock(blocker)] : []),
                ...(command.kind === "add" && plan.history.undo
                  ? ["Changes before it can’t be undone any more."]
                  : []),
                ...warnings,
              ].join(" ")
            : "No changes were needed.",
          stale: false,
          failed: false,
          needsAttention: Boolean(
            made &&
            (warnings.length || blocker || rebuildNeedsReview(result.data)),
          ),
          undoSteps: made && undoable && !blocker ? 1 : 0,
        };
        // A note that saves by itself must not hide why another edit failed.
        setFeedback((current) =>
          isNoteEdit(command) && current?.failed && !current.note
            ? current
            : saved,
        );
        if (made && !isNoteEdit(command)) onChanged(changedIds(result.data));
        onSaved(command, result.data);
        return;
      }
      case "canceled":
      case "requires_overwrite":
        cancelPending();
        setFeedback({
          message:
            result.status === "canceled"
              ? "Action canceled."
              : "Review the selected file before confirming replacement.",
          stale: false,
          failed: false,
        });
        return;
      case "requires_confirmation":
        if (command.kind === "add")
          setPending({ ...command, outcome: result.data });
        else if (shown && command.kind !== "replay") {
          const unseen = unseenOf(result.data, shown);
          setPending({
            ...command,
            outcome: result.data,
            unseen: unseen.length ? unseen : result.data.analysis.warnings,
            advance,
          });
        } else
          setFeedback({
            message:
              "Nothing was changed, because the schedule kept changing. Try again.",
            stale: true,
            failed: true,
            note: isNoteEdit(command),
          });
        return;
      case "stale_revision":
      case "blocked":
      case "validation_error":
      case "failure":
        cancelPending();
        setFeedback({
          message: editError(result.error, command),
          stale: needsScheduleReload(result.error.code),
          failed: true,
          note: isNoteEdit(command),
        });
        return;
      default:
        unreachableResult(result);
    }
  }

  function submit(
    command: EditCommand,
    advance = false,
    shown: ShownWarnings | null = null,
  ) {
    return runOperation(async (isSelectionCurrent, { isPlanCurrent }) => {
      const noteEdit = command.kind === "edit" && isNoteEdit(command);
      // Note saves belong to the open plan, not only the active shift selection.
      const isStillCurrent = noteEdit ? isPlanCurrent : isSelectionCurrent;
      if (noteEdit) {
        savingNote.current = command.request.assignment_id;
        setNoteSaving(true);
      } else setFeedback(null);
      try {
        const result =
          command.kind === "add"
            ? await sendEdit(command, warningIds(shown))
            : await saveNow(command, shown);
        markNote(
          command,
          result.status === "success" || result.status === "no_change",
        );
        if (
          noteEdit &&
          "error" in result &&
          needsScheduleReload(result.error.code)
        )
          setRejectedNoteRevision(command.request.expected_schedule_revision);
        if (!isStillCurrent()) {
          if (result.status === "success") onOutdated();
          return;
        }
        outcome(result, command, shown, advance);
        if (result.status === "success" && advance)
          await onAdvance(isSelectionCurrent);
      } catch (e) {
        markNote(command, false);
        if (isStillCurrent()) {
          cancelPending();
          setFeedback({
            message: errorText(e),
            stale: true,
            failed: true,
            note: noteEdit,
          });
        }
      } finally {
        savingNote.current = null;
        setNoteSaving(false);
      }
    });
  }

  /**
   * Saves one edit after another. Each is its own undo step. It stops at the
   * first one that fails and says how far it came.
   */
  function submitAll(
    total: number,
    /** The next edit, a note blocking a lock, or null at the end of history. */
    next: (
      index: number,
      last: EditorOutcome | null,
    ) => RowEditCommand | string | null,
    describe: (saved: readonly SavedEdit[]) => EditFeedback,
    onFinished?: (saved: readonly SavedEdit[]) => void,
    onComplete?: (result: BatchEditResult) => void,
  ) {
    void runOperation(async (_isSelectionCurrent, { isPlanCurrent }) => {
      setFeedback(null);
      cancelPending();
      const saved: SavedEdit[] = [];
      const committedIds = new Set<string>();
      let stoppedEarly = false;
      function stopped(reason: string, stale: boolean, note = false) {
        const made = `Made ${saved.length} of ${plural(total, "change")}, then stopped.`;
        setFeedback({
          message:
            saved.length > 0
              ? `${made} ${reason}`.trim() + replayNotice(saved)
              : reason,
          stale,
          failed: true,
          note,
        });
      }
      let last: EditorOutcome | null = null;
      try {
        for (let i = 0; i < total; i++) {
          const command = next(i, last);
          if (typeof command === "string") {
            stoppedEarly = true;
            stopped(command, false, true);
            return;
          }
          if (!command) break;
          const result = await saveNow(command);
          if (result.status === "success") {
            saved.push({ command, outcome: result.data });
            for (const id of changedIds(result.data)) committedIds.add(id);
          } else if (result.status === "no_change" && command.kind === "edit") {
            committedIds.add(command.request.assignment_id);
            for (const id of Object.keys(
              command.request.other_lock_revisions ?? {},
            ))
              committedIds.add(id);
          }
          if (!isPlanCurrent()) {
            stoppedEarly = true;
            if (saved.length > 0) onOutdated();
            return;
          }
          if (result.status !== "success" && result.status !== "no_change") {
            stoppedEarly = true;
            if ("error" in result)
              stopped(
                editError(result.error, command),
                needsScheduleReload(result.error.code),
              );
            else outcome(result, command);
            return;
          }
          last = result.data;
        }
        setFeedback(describe(saved));
      } catch (e) {
        stoppedEarly = true;
        if (saved.length > 0) onOutdated();
        if (isPlanCurrent()) {
          setFeedback({ message: errorText(e), stale: true, failed: true });
        }
      } finally {
        if (saved.length > 0) {
          onChanged(new Set(saved.flatMap((s) => [...changedIds(s.outcome)])));
          // Also when it failed. The saves before that are on the server.
          if (isPlanCurrent()) onChainSaved(saved);
        }
        if (isPlanCurrent()) {
          onFinished?.(saved);
          onComplete?.({
            status: stoppedEarly
              ? committedIds.size > 0
                ? "partial"
                : "failed"
              : "completed",
            committedIds,
          });
        }
      }
    });
  }

  function editFor(
    targetRow: Assignment,
    action: EditorAction,
    advance = false,
    /** Ids of the warnings shown before the click. Any other one asks. */
    shown: readonly string[] | null = null,
    callOff?: CallOffWindow,
  ) {
    if (!schedule || (action.kind === "lock" && blockedByNote([targetRow.id])))
      return;
    void submit(
      {
        kind: "edit",
        previousId: targetRow.assigned_employee_id,
        request: {
          schedule_id: schedule.id,
          assignment_id: targetRow.id,
          call_off: callOff,
          expected_assignment_revision: targetRow.revision,
          expected_schedule_revision: schedule.revision,
          action,
        },
      },
      advance,
      shown,
    );
  }

  function performSwap(
    first: Assignment,
    second: Assignment,
    /** Each warning shown beside the person it affects. */
    shown: readonly SwapWarning[] | null = null,
  ) {
    if (!schedule || first.id === second.id) return;
    void submit(
      {
        kind: "swap",
        request: {
          schedule_id: schedule.id,
          first_assignment_id: first.id,
          second_assignment_id: second.id,
          expected_first_assignment_revision: first.revision,
          expected_second_assignment_revision: second.revision,
          expected_schedule_revision: schedule.revision,
        },
      },
      false,
      shown,
    );
  }

  function replay(head: Head | null) {
    if (head && schedule && !blockedByNote(head.locking_ids))
      void submit({ kind: "replay", request: replayOf(schedule.id, head) });
  }

  function replaySteps(direction: Direction, steps: number) {
    if (!plan || steps <= 0) return;
    const { schedule, history } = plan;
    if (steps === 1) {
      replay(history[direction]);
      return;
    }
    submitAll(
      steps,
      (_, last) => {
        const head = (last?.history ?? history)[direction];
        if (!head) return null;
        return (
          noteBlocker(head.locking_ids) ?? {
            kind: "replay",
            request: replayOf(schedule.id, head),
          }
        );
      },
      (saved) => {
        const notice = replayNotice(saved);
        return {
          message: `${plural(saved.length, "change")} ${direction === "undo" ? "undone" : "redone"}.${notice}`,
          stale: false,
          failed: false,
          needsAttention: !!notice,
        };
      },
    );
  }

  function addFor(request: Omit<AddShiftRequest, "acknowledged_warning_ids">) {
    void submit({ kind: "add", request });
  }

  function askRemove(shift: Assignment) {
    if (!blockedByNote([shift.id], "removed"))
      setPending({ kind: "remove", shift });
  }

  function remove(
    targetRow: Assignment,
    warnings: RemovedShift["pay_warnings"],
  ) {
    if (!plan || !schedule || blockedByNote([targetRow.id], "removed")) return;
    const what = describeShift(targetRow, plan);
    const request = {
      schedule_id: schedule.id,
      expected_schedule_revision: schedule.revision,
      assignment_id: targetRow.id,
      expected_assignment_revision: targetRow.revision,
      acknowledged_warning_ids: warnings.map((w) => w.warning_id),
    };
    void runOperation(async (isCurrent) => {
      setFeedback(null);
      cancelPending();
      try {
        const result = await removeShift(request);
        if (result.status === "success")
          rememberRemoval(targetRow, result.data.schedule);
        if (!isCurrent()) {
          if (result.status === "success") onOutdated();
          return;
        }
        if (result.status === "requires_confirmation") {
          setPending({
            kind: "remove",
            shift: targetRow,
            warnings: result.data.pay_warnings,
          });
        } else if (result.status === "success") {
          setFeedback({
            message: [`${what} was removed.`, ...warningTexts(result)].join(
              " ",
            ),
            stale: false,
            failed: false,
          });
          onRemoved(result.data);
        } else
          setFeedback(
            "error" in result
              ? {
                  message: describeError(result.error),
                  stale: needsScheduleReload(result.error.code),
                  failed: true,
                }
              : {
                  message: "Reload this schedule before removing the shift.",
                  stale: true,
                  failed: true,
                },
          );
      } catch (e) {
        if (isCurrent())
          setFeedback({ message: errorText(e), stale: true, failed: true });
      }
    });
  }

  function confirm() {
    if (
      !pending ||
      pending.kind === "remove" ||
      pending.request.schedule_id !== schedule?.id ||
      pending.request.expected_schedule_revision !== schedule.revision
    )
      return;
    const ids = pending.outcome.analysis.warnings.map((w) => w.warning_id);
    void submit(pending, pending.kind !== "add" && pending.advance, ids);
  }

  function batchEdit(
    targets: readonly Assignment[],
    kind: "lock" | "unlock" | "open",
    /** Time off owns its own undo and needs the committed steps, even on failure. */
    onFinished?: (saved: readonly SavedEdit[]) => void,
    /** Reports final batch outcome without altering ordinary undo ownership. */
    onComplete?: (result: BatchEditResult) => void,
  ) {
    if (!plan || !schedule || targets.length === 0) {
      onComplete?.({ status: "blocked", committedIds: new Set() });
      return;
    }
    const eligible = targets.filter((row) => batchEditApplies(kind, row));
    if (
      kind === "lock" &&
      noteDrafts?.size &&
      blockedByNote(eligible.map((row) => row.id))
    ) {
      onFinished?.([]);
      onComplete?.({ status: "blocked", committedIds: new Set() });
      return;
    }
    if (eligible.length === 0) {
      onFinished?.([]);
      setFeedback({
        message: "No selected shifts needed that change.",
        stale: false,
        failed: false,
      });
      onComplete?.({ status: "blocked", committedIds: new Set() });
      return;
    }
    // Opening shifts needs a separate rule decision for each person. Locks
    // change no staffing and share one revision check and history entry.
    const otherLocks =
      kind !== "open" && eligible.length > 1
        ? Object.fromEntries(
            eligible.slice(1).map((row) => [row.id, row.revision]),
          )
        : null;
    submitAll(
      otherLocks ? 1 : eligible.length,
      (index, last) => {
        const row = eligible[index]!;
        return {
          kind: "edit",
          previousId: row.assigned_employee_id,
          request: {
            schedule_id: schedule.id,
            assignment_id: row.id,
            expected_assignment_revision: row.revision,
            expected_schedule_revision: (last?.schedule ?? schedule).revision,
            action: { kind },
            ...(otherLocks && { other_lock_revisions: otherLocks }),
          },
        };
      },
      (saved) => {
        // A single blocked step would leave a batch only partly undone.
        // Typed time off removes its own approval before undoing the shifts.
        const blocker =
          !onFinished &&
          saved.find((edit) => edit.outcome.analysis.undo_blocker)?.outcome
            .analysis.undo_blocker;
        const message =
          saved.length > 0
            ? describeBatch(kind === "open" ? "open" : `${kind}ed`, saved, plan)
            : "No changes were needed.";
        return {
          message: blocker
            ? `${message} ${describeUndoBlock(blocker)}`
            : message,
          stale: false,
          failed: false,
          needsAttention: !!blocker,
          // Undo keeps a limited number of steps.
          undoSteps:
            !onFinished &&
            !blocker &&
            saved.length <= (saved.at(-1)?.outcome.history.undo_count ?? 0)
              ? saved.length
              : 0,
        };
      },
      onFinished,
      onComplete,
    );
  }

  // The server analyzes and saves both moves together, so the chain is never
  // half applied and one undo reverts it.
  function applyDominoChain(
    target: Assignment,
    { empAId, shiftA, empBId }: DominoChain,
    callOff?: CallOffWindow,
  ) {
    if (!schedule || target.id === shiftA.id) return;
    void submit(
      {
        kind: "pair",
        request: {
          call_off: callOff,
          schedule_id: schedule.id,
          expected_schedule_revision: schedule.revision,
          first: {
            assignment_id: target.id,
            expected_assignment_revision: target.revision,
            employee_id: empAId,
          },
          second: {
            assignment_id: shiftA.id,
            expected_assignment_revision: shiftA.revision,
            employee_id: empBId,
          },
        },
      },
      false,
      // The two-person preview shows hours only. Ask about all warnings
      // from the combined move, even if one arose in a single-person read.
      [],
    );
  }

  return {
    pending,
    cancelPending,
    isSavingNote: (id: string) => savingNote.current === id,
    /** The write in progress is a note saving by itself. */
    noteSaving,
    notesOutdated: schedule?.revision === rejectedNoteRevision,
    failedNotes,
    editFor,
    batchEdit,
    applyDominoChain,
    performSwap,
    replay,
    undoSteps: (steps: number) => replaySteps("undo", steps),
    redoSteps: (steps: number) => replaySteps("redo", steps),
    askRemove,
    addFor,
    remove,
    confirm,
  };
}
