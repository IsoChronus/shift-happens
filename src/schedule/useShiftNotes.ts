import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { positionWithSlot, type AssignmentIndex } from "../lib/board";
import { displayShiftInterval } from "../lib/localDateTime";
import type { Assignment } from "../lib/schedules";
import { normalizedNote, notesError } from "../lib/text";

type DraftNote = { text: string; original: string; shift: string };
type SavedNote = Pick<Assignment, "id" | "notes">;

export function noteConflict(draft: DraftNote | undefined, row: SavedNote) {
  if (!draft) return false;
  const saved = normalizedNote(row.notes);
  return draft.original !== saved && normalizedNote(draft.text) !== saved;
}

export function useShiftNotes() {
  // This workspace is keyed by schedule. Stepping away from a shift keeps its
  // draft here until useNotesAutosave has saved it.
  const [drafts, setDrafts] = useState(() => new Map<string, DraftNote>());
  const noteDrafts = useMemo(
    () => new Map([...drafts].map(([id, draft]) => [id, draft.text])),
    [drafts],
  );
  const hasDraftNotes = noteDrafts.size > 0;
  function updateDraft(id: string, change?: { text: string; row: Assignment }) {
    setDrafts((previous) => {
      if (!change && !previous.has(id)) return previous;
      const next = new Map(previous);
      // Keep the note typed last at the end, so it is also saved last.
      next.delete(id);
      if (change) {
        const previousDraft = previous.get(id);
        next.set(id, {
          text: change.text,
          original: previousDraft?.original ?? normalizedNote(change.row.notes),
          // Still identify the note if a reload no longer contains its shift.
          shift:
            previousDraft?.shift ??
            `${positionWithSlot(change.row)} · ${displayShiftInterval(change.row, true)}`,
        });
      }
      return next;
    });
  }
  // Undo, redo or a reload can restore exactly what the manager typed.
  // Retire only drafts that now match the saved text. Saving trims a note, so
  // spaces and new lines around it are not a difference.
  const reconcileNotes = useCallback(
    (rows: readonly SavedNote[], ownSave = false) => {
      setDrafts((previous) => {
        if (!previous.size) return previous;
        let next = previous;
        for (const { id, notes } of rows) {
          const draft = previous.get(id);
          if (!draft) continue;
          const saved = normalizedNote(notes);
          const matches = normalizedNote(draft.text) === saved;
          if (!matches && !ownSave) continue;
          if (next === previous) next = new Map(previous);
          if (matches) next.delete(id);
          // More typing during our save continues from the text we just
          // wrote. A reload or replay must never move this baseline.
          else next.set(id, { ...draft, original: saved });
        }
        return next;
      });
    },
    [],
  );
  function discardNotes() {
    setDrafts(new Map());
  }
  return {
    drafts,
    noteDrafts,
    hasDraftNotes,
    updateDraft,
    reconcileNotes,
    discardNotes,
  };
}

/**
 * Saves note drafts after 650ms without typing, also for a shift that is no
 * longer open. `leaveNote` handles focus leaving a shift's note.
 */
export function useNotesAutosave({
  noteDrafts,
  roster,
  paused,
  onSave,
}: {
  noteDrafts: ReadonlyMap<string, DraftNote>;
  roster: AssignmentIndex | undefined;
  /** Nothing can be saved now, for example while another save runs. */
  paused: boolean;
  onSave: (row: Assignment, text: string) => void;
}) {
  // The text last sent for each shift. A save that failed is not sent again
  // until the manager changes or leaves the note, or the schedule changes.
  const sent = useRef(new Map<string, string>());
  const [restarts, setRestarts] = useState(0);

  function unsaved(id: string) {
    const row = roster?.get(id);
    const draft = noteDrafts.get(id);
    return !row ||
      row.locked ||
      !draft ||
      noteConflict(draft, row) ||
      notesError(draft.text)
      ? null
      : { row, text: draft.text };
  }
  function save({ row, text }: { row: Assignment; text: string }) {
    sent.current.set(row.id, text);
    onSave(row, text);
  }

  /** Saves the first note still waiting for that. False when none is. */
  function saveWaitingNote() {
    if (paused) return false;
    for (const id of noteDrafts.keys()) {
      const note = unsaved(id);
      if (!note || sent.current.get(id) === note.text) continue;
      save(note);
      return true;
    }
    return false;
  }

  const autosave = useEffectEvent(() => {
    // A save disables buttons and changes the shift's revision. Wait while a
    // button is pressed or something open still uses the current revision.
    if (
      document.querySelector(
        "button:active, .sb-card.is-dragging, .board-ctx-menu, .board-floating-dock.is-swap, dialog[open]:not(.sheet), :popover-open",
      )
    )
      return true;
    return saveWaitingNote();
  });

  useEffect(() => {
    sent.current.clear();
  }, [roster]);
  useEffect(() => {
    if (paused || !noteDrafts.size) return;
    const timer = window.setInterval(() => {
      // A conflict or invalid draft waits for a user edit or roster change.
      if (!autosave()) window.clearInterval(timer);
    }, 650);
    return () => window.clearInterval(timer);
  }, [noteDrafts, roster, paused, restarts]);

  function leaveNote(id: string, to: EventTarget | null) {
    sent.current.delete(id);
    // Saving at once would disable the control being pressed before its click
    // arrives. Leave the note to the timer unless the manager is leaving.
    // Finalize, Print and Export need the note saved first. The result bar's
    // Undo belongs to its message, which a saved note would replace.
    if (
      to instanceof Element &&
      to.closest(
        ".ws-dock-shell, .ws-top-status, .ws-top-history, .result-bar, dialog.sheet, .board-grid, .handoff-shell, .sb-card, .sb-wrap",
      ) &&
      !to.closest("a")
    ) {
      setRestarts((count) => count + 1);
      return;
    }
    const note = paused ? null : unsaved(id);
    if (note) save(note);
  }
  return { leaveNote, saveWaitingNote };
}
