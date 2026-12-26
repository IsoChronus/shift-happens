import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { rangeText } from "../inbox/words";
import type { AssignmentIndex } from "../lib/board";
import { shownWarningIds } from "../lib/candidateRanking";
import {
  archiveEntry,
  getEntry,
  updatePto,
  saveEntry,
  type PtoData,
  type PtoEntry,
} from "../lib/availabilityPto";
import { readCommandResult } from "../lib/ipc";
import { errorText, mutationFeedback } from "../lib/recordFeedback";
import type { EditorOutcome, Head, HistoryState } from "../lib/scheduleEditor";
import type { Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import type {
  EditFeedback,
  useAssignmentEdits,
} from "../schedule/useAssignmentEdits";
import type { SavedEdit } from "../schedule/editSentence";
import { useStableHandler } from "../schedule/useStableHandler";
import type { RunOperation } from "../schedule/useWorkspaceOperation";
import { isMoved, movesOf } from "./outcome";
import type { Book } from "./parse";
import type { Action } from "./resolve";
import { wholeDaysOff, type ChangeCheck } from "./useChangeCheck";

type Moves = ReturnType<typeof movesOf>;
type Edits = Pick<
  ReturnType<typeof useAssignmentEdits>,
  "editFor" | "batchEdit" | "performSwap" | "undoSteps"
>;
export interface OpenPlan {
  readonly schedule: Schedule;
  readonly history: HistoryState;
  readonly policy: SchedulingPolicy;
  readonly roster: AssignmentIndex;
}

/** Time off is a record of its own, which the board's Undo cannot reach. */
interface SavedTimeOff {
  readonly row: PtoEntry;
  /** It was a request, and becomes one again when it is taken back. */
  readonly wasRequest: boolean;
  readonly name: string;
  readonly days: string;
  readonly planned: number;
  readonly opened: number;
  readonly undo: Head | null;
  readonly isBack: boolean;
}

export const backText = ({ name, days, wasRequest }: SavedTimeOff) =>
  wasRequest
    ? `${name}’s request for ${days} waits in the Inbox again.`
    : `${name}’s time off is taken back.`;

/**
 * Saves a typed change with the same commands as the rest of the board. The
 * text stays in the field until the change is in the schedule, so a refused
 * one can be corrected.
 */
export function useSaving({
  plan: { schedule, history },
  busy,
  runOperation,
  setFeedback,
  edits: { editFor, batchEdit, performSwap, undoSteps },
  onSaved,
}: {
  plan: OpenPlan;
  busy: boolean;
  runOperation: RunOperation;
  setFeedback: Dispatch<SetStateAction<EditFeedback | null>>;
  edits: Edits;
  /** Empties the field for the next change, if it still says the same. */
  onSaved: (text: string, pause?: boolean) => void;
}) {
  const sent = useRef<{
    readonly text: string;
    readonly moves: Moves;
    readonly revision: number;
  } | null>(null);
  const [timeOff, setTimeOff] = useState<SavedTimeOff | null>(null);
  const withShifts =
    timeOff?.undo != null &&
    timeOff.undo.expected_schedule_revision === schedule.revision &&
    timeOff.undo.entry_id === history.undo?.entry_id &&
    timeOff.opened <= history.undo_count;
  const send = (text: string, moves: Moves) => {
    sent.current = { text, moves, revision: schedule.revision };
  };
  // Only retire a typed change when the editor reports all of its moves.
  // The field may have been edited while the command was in flight.
  function saved(edits: readonly SavedEdit[]) {
    const pending = sent.current;
    if (
      !pending ||
      edits.at(-1)?.outcome.schedule.revision === pending.revision
    )
      return;
    const changed = new Map<string, EditorOutcome["assignment"]>();
    for (const {
      outcome: { assignment, secondary_assignment },
    } of edits) {
      changed.set(assignment.id, assignment);
      if (secondary_assignment)
        changed.set(secondary_assignment.id, secondary_assignment);
    }
    if (!pending.moves.every(([id, to]) => isMoved(changed.get(id), to)))
      return;
    sent.current = null;
    setTimeOff(null);
    onSaved(pending.text);
  }
  const timeOffSaved = useStableHandler(onSaved);

  /** Runs one time off command. Returns the saved entry. */
  async function saveRow(work: () => ReturnType<typeof saveEntry>) {
    const saved: { row?: PtoEntry } = {};
    await runOperation(async (isCurrent) => {
      setFeedback(null);
      try {
        const result = await work();
        if (!isCurrent()) return;
        mutationFeedback(
          result,
          (row) => {
            if (!("entry_type" in row)) saved.row = row;
          },
          setFeedback,
          null,
        );
      } catch (error) {
        if (isCurrent())
          setFeedback({
            message: errorText(error),
            stale: false,
            failed: true,
          });
      }
    });
    return saved.row;
  }

  async function addTimeOff(
    action: Extract<Action, { kind: "off" }>,
    check: ChangeCheck,
    book: Book,
    text: string,
  ) {
    if (!check.timeOff) return;
    const { opens, exactRequest: request } = check.timeOff;
    if (request === "ambiguous") return;
    const data = wholeDaysOff(action.id, action);
    const row = await saveRow(async () => {
      if (!request) return saveEntry(null, data);
      // The list leaves the notes out, and saving without them clears them.
      const { notes } = readCommandResult(await getEntry(request));
      return updatePto(request, { ...data, notes });
    });
    if (!row) return;
    const days = rangeText(action.first, action.last);
    const name = book.person(action.id).label;
    const saved = {
      row,
      wasRequest: request !== null,
      name,
      days,
      planned: opens.length,
      opened: 0,
      undo: null,
      isBack: false,
    };
    setTimeOff(saved);
    if (opens.length > 0) {
      // A later edit can open the same shifts. Only undo our own saved steps.
      batchEdit(opens, "open", (edits) => {
        setTimeOff({
          ...saved,
          opened: edits.length,
          undo: edits.at(-1)?.outcome.history.undo ?? null,
        });
        timeOffSaved(text, edits.length !== opens.length);
      });
    } else {
      timeOffSaved(text);
      setFeedback({
        message: `${name} is off ${days}.`,
        stale: false,
        failed: false,
      });
    }
  }

  async function takeBack() {
    if (!timeOff || busy) return;
    const { row, wasRequest, opened } = timeOff;
    const asked: PtoData = {
      ...wholeDaysOff(row.employee_id, {
        first: row.start_date,
        last: row.end_date,
      }),
      notes: row.notes,
      status: "requested",
    };
    const gone = await saveRow(() =>
      wasRequest ? updatePto(row, asked) : archiveEntry(row),
    );
    if (!gone) return;
    setTimeOff({ ...timeOff, isBack: true });
    // Only while the opened shifts are still the last thing that changed.
    if (withShifts) undoSteps(opened);
    else
      setFeedback({
        message: `${backText(timeOff)}${opened > 0 ? " The shifts stay as they are now." : ""}`,
        stale: false,
        failed: false,
      });
  }

  function save(action: Action, check: ChangeCheck, book: Book, text: string) {
    switch (action.kind) {
      case "assign":
        send(text, movesOf(action, check));
        editFor(
          action.row,
          { kind: "assign", employee_id: action.id },
          false,
          check.person ? shownWarningIds(check.person.candidate) : [],
        );
        return;
      case "open": {
        const { rows } = action;
        send(text, movesOf(action, check));
        if (rows.length === 1) editFor(rows[0]!, { kind: "open" });
        else batchEdit(rows, "open");
        return;
      }
      case "swap":
        send(text, movesOf(action, check));
        performSwap(
          action.first,
          action.second,
          check.swap?.flatMap(({ candidate, reasons }) => {
            const codes = new Set(candidate.warnings.map(({ code }) => code));
            if (reasons.some((r) => r.kind === "too many days in a row"))
              codes.add("max_consecutive_workdays");
            return [...codes].map((code) => ({
              employee_id: candidate.employee_id,
              code,
            }));
          }) ?? [],
        );
        return;
      case "off":
        void addTimeOff(action, check, book, text);
        return;
      default:
    }
  }

  return {
    save,
    saved,
    /** The field no longer holds the change that was sent. */
    forget: () => {
      sent.current = null;
      setFeedback((shown) => (shown?.failed && !shown.stale ? null : shown));
    },
    timeOff,
    /** Taking it back puts the opened shifts back too. */
    withShifts,
    takeBack: () => void takeBack(),
  };
}
