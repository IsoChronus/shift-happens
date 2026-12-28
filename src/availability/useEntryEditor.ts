import { useCallback, useState } from "react";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useWriteGuard } from "../hooks/useWindowDraft";
import {
  archiveEntry,
  entryData,
  getEntry,
  saveEntry,
  updatePto,
  type AvailabilityType,
  type Entry,
  type EntryDraft,
  type Occurrence,
  type PtoEntry,
} from "../lib/availabilityPto";
import { entryPeriod } from "./intervalPreview";

export function newEntry(
  kind: "availability" | "pto",
  type: AvailabilityType,
  employeeId: string,
  start: string,
  end: string,
): EntryDraft {
  const base = {
    employee_id: employeeId,
    start_date: start,
    end_date: end,
    is_full_day: true,
    start_time: null,
    end_time: null,
    active_status: "active" as const,
    notes: null,
  };
  return kind === "availability"
    ? { ...base, entry_type: type }
    : { ...base, status: "requested" };
}

/** `refresh` gets the entry as it was saved, read again or archived. */
export function useEntryEditor(refresh: (entry?: Entry) => void) {
  const [draft, setDraft] = useState<{
    row: Entry | null;
    data: EntryDraft;
    lockKind?: boolean;
  } | null>(null);
  const [confirmation, setConfirmation] = useState<Entry | null>(null);
  const mutation = useRecordMutation();
  // Keep write protection active for both quick actions and drawer saves.
  useWriteGuard(mutation.busy, "time off changes", mutation.feedback?.failed);
  const { run, setFeedback } = mutation;
  const open = useCallback(
    (row: Entry | null, data: EntryDraft, lockKind = false) => {
      setDraft({ row, data, lockKind });
      setFeedback(null);
    },
    [setFeedback],
  );

  function close() {
    setDraft(null);
    setFeedback(null);
  }

  function show(row: Entry) {
    setDraft({ row, data: entryData(row) });
    refresh(row);
  }

  function reload() {
    const row = draft?.row;
    if (row)
      void run(() => getEntry(row), {
        success: "Loaded the latest saved version.",
        onSuccess: show,
      });
  }

  function save(
    data: EntryDraft,
    dates?: readonly string[],
    following?: readonly Occurrence[],
    onSaved?: () => void,
  ) {
    const series = following ?? dates;
    const label = "entry_type" in data ? "Availability" : "Time off";
    void run(() => saveEntry(draft?.row ?? null, data, dates, following), {
      success: series
        ? `${following ? "Updated" : "Saved"} availability for ${series.length} ${series.length === 1 ? "date" : "dates"}.`
        : `${label} entry saved.`,
      onSuccess: (saved) => {
        close();
        refresh(series ? undefined : saved);
        if (onSaved) requestAnimationFrame(onSaved);
      },
    });
  }

  function archive() {
    if (!confirmation) return;
    void run(() => archiveEntry(confirmation), {
      success:
        "entry_type" in confirmation
          ? "Availability entry archived."
          : "Time off entry archived.",
      onSuccess: (archived) => {
        setConfirmation(null);
        close();
        refresh(archived);
      },
      onFailure: () => setConfirmation(null),
    });
  }
  return {
    ...mutation,
    draft,
    open,
    close,
    reload,
    save,
    confirmation,
    setConfirmation,
    archive,
  };
}

/** One-click approve or deny for a PTO request, keeping the last decision for Undo. */
export function usePtoDecision(
  run: ReturnType<typeof useRecordMutation>["run"],
  refresh: () => void,
) {
  const [last, setLast] = useState<{
    entry: PtoEntry;
    employeeName: string;
    action: "approved" | "denied";
  } | null>(null);

  function decide(
    entry: PtoEntry,
    action: "approved" | "denied",
    employeeName: string,
    success: string | null,
  ) {
    const updated = { ...entryData(entry), status: action };
    void run(() => updatePto(entry, updated), {
      success,
      onSuccess: (saved) => {
        setLast({ entry: saved, employeeName, action });
        refresh();
      },
    });
  }

  // Callers disable Undo while busy, so it never races the decision it reverts.
  function undo() {
    if (!last) return;
    const restored = { ...entryData(last.entry), status: "requested" as const };
    void run(() => updatePto(last.entry, restored), {
      success: `Restored the time off request for ${last.employeeName}, ${entryPeriod(last.entry)}.`,
      onSuccess: () => {
        setLast(null);
        refresh();
      },
      onFailure: () => setLast(null),
    });
  }

  return { last, dismiss: () => setLast(null), decide, undo };
}
