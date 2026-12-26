import { useMemo, useState } from "react";
import { entryPeriod } from "../availability/intervalPreview";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { guardWrite } from "../hooks/useWindowDraft";
import { useAnnouncement } from "../lib/announce";
import type { AttentionSummary } from "../lib/attentionSignals";
import { entryData, updatePto, type PtoEntry } from "../lib/availabilityPto";
import type { CommandResult } from "../lib/ipc";

/** "requested" is a decision that was undone here. */
type Status = "requested" | "approved" | "denied";
export interface RequestRow {
  readonly entry: PtoEntry;
  readonly employeeName: string;
  readonly status: Status;
}

const spoken: Record<Status, string> = {
  approved: "Approved time off for",
  denied: "Denied time off for",
  requested: "Waiting again: time off for",
};

const batchVerb: Record<Status, string> = {
  approved: "Approved",
  denied: "Denied",
  requested: "Reopened",
};

/** Approve, deny and undo. Each decided request keeps its place and its own
 * Undo until the page closes, and a decision shows at once instead of waiting
 * for the summary to load again. */
export function useRequestDecisions(
  pending: AttentionSummary["pendingPto"],
  scope: "page" | "window",
) {
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  /** In the order they were made. */
  const [decisions, setDecisions] = useState<ReadonlyMap<string, RequestRow>>(
    new Map(),
  );
  const [announcement, setAnnouncement] = useState<{
    readonly text: string;
    readonly key: number;
  } | null>(null);
  useAnnouncement(announcement?.text ?? null, "polite", announcement?.key);

  const { rows, lastDecided } = useMemo(() => {
    const merged = new Map<string, RequestRow>(
      pending.map(({ entry, employeeName }) => [
        entry.id,
        { entry, employeeName, status: "requested" },
      ]),
    );
    let lastDecided: RequestRow | undefined;
    for (const [id, made] of decisions) {
      const listed = merged.get(id);
      // A list read before the decision still has the older revision.
      if (listed && listed.entry.revision > made.entry.revision) continue;
      merged.set(id, made);
      // Z follows decision order, but only while that decision still shows.
      if (made.status !== "requested") lastDecided = made;
    }
    const rows = [...merged.values()].sort(
      (a, b) =>
        a.entry.start_date.localeCompare(b.entry.start_date) ||
        a.employeeName.localeCompare(b.employeeName) ||
        a.entry.id.localeCompare(b.entry.id),
    );
    return { rows, lastDecided };
  }, [pending, decisions]);

  function change(
    selection: RequestRow | readonly RequestRow[],
    status: Status,
    onSaved: (saved: readonly RequestRow[]) => void,
    onFailure?: () => void,
  ) {
    const selected = "entry" in selection ? [selection] : selection;
    if (!selected.length) return;
    // One busy interval covers the whole selection. Keep a separate Undo
    // for each successful decision, including any before a failed write.
    const decide = async () => {
      let result: CommandResult<PtoEntry> | undefined;
      const saved: RequestRow[] = [];
      try {
        for (const row of selected) {
          result = await updatePto(row.entry, {
            ...entryData(row.entry),
            status,
          });
          if (result.status !== "success" && result.status !== "no_change") {
            if (selected.length > 1 && "error" in result) {
              const prefix =
                saved.length > 0
                  ? `Saved ${saved.length} of ${selected.length} requests. `
                  : "";
              return {
                ...result,
                error: {
                  ...result.error,
                  message: `${prefix}Failed on ${row.employeeName} (${entryPeriod(row.entry)}): ${result.error.message}`,
                },
              };
            }
            return result;
          }
          saved.push({ ...row, entry: result.data, status });
        }
        return result!;
      } finally {
        // Updating the request dates after each write would reload all the
        // changing calendar windows in the middle of a bulk approval.
        if (saved.length) {
          setDecisions((current) => {
            const next = new Map(current);
            for (const row of saved) {
              next.delete(row.entry.id);
              next.set(row.entry.id, row);
            }
            return next;
          });
          setAnnouncement((prev) => ({
            text:
              saved.length === 1
                ? `${spoken[status]} ${saved[0]!.employeeName}, ${entryPeriod(saved[0]!.entry)}.`
                : `${batchVerb[status]} ${saved.length} time off requests.`,
            key: (prev?.key ?? 0) + 1,
          }));
          onSaved(saved);
        }
      }
    };
    void run(() => guardWrite("time off decisions", decide, scope, "saved"), {
      success: null,
      ...(onFailure && { onFailure }),
    });
  }

  /** Drops what this page remembers, of one request or of all, so the list
   * shows what is saved. */
  function forget(id?: string) {
    setDecisions((current) =>
      id === undefined
        ? new Map()
        : new Map([...current].filter(([key]) => key !== id)),
    );
    setFeedback(null);
  }

  return {
    rows,
    busy,
    feedback,
    forget,
    change,
    lastDecided,
  };
}
