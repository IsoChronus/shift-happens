import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import type { AffectedShift, PtoEntry } from "../lib/availabilityPto";
import { positionWithSlot } from "../lib/board";
import { groupBy } from "../lib/grouping";
import { displayShiftInterval } from "../lib/localDateTime";
import { plural } from "../lib/text";
import { Confirmation } from "../RecordControls";
import { entryPeriod, ownTimeOffConflict } from "./intervalPreview";
import { affectedSchedules, requestConflicts } from "./requestEffect";

export interface ApprovalCandidate {
  readonly entry: PtoEntry;
  readonly employeeName: string;
}

interface PendingWarning<TTarget extends ApprovalCandidate> {
  readonly target: TTarget;
  readonly shifts: readonly AffectedShift[];
  readonly own: boolean;
  readonly version: number;
  readonly epoch: number;
  readonly deps: readonly unknown[];
}

function depsDiffer(a: readonly unknown[], b: readonly unknown[]) {
  return (
    a.length !== b.length || a.some((value, idx) => !Object.is(value, b[idx]))
  );
}

function renderShiftWarning(shifts: readonly AffectedShift[]) {
  const groups = groupBy(
    shifts,
    (s) => `${displayShiftInterval(s)} (${positionWithSlot(s)})`,
  );
  const shown = [...groups].slice(0, 4);
  const more =
    shifts.length - shown.reduce((n, [, rows]) => n + rows.length, 0);
  return (
    <p>
      You will need to cover {plural(shifts.length, "overlapping shift")}
      {affectedSchedules(shifts)} on the board.{" "}
      {shown
        .map(([text, rows]) =>
          rows.length > 1 ? `${text} ×${rows.length}` : text,
        )
        .join(", ")}
      {more ? ` and ${more} more` : ""}.
    </p>
  );
}

/**
 * Shared conflict-checked PTO approval guard used by both Calendar and List
 * views on Time Off.
 *
 * - Runs `requestConflicts(entry)` before approving.
 * - Cancels in-flight checks and dismisses pending confirmations whenever any
 *   tracked source snapshot, route, or external screen change invalidates the
 *   loaded state.
 * - Releases its own checking lock BEFORE invoking `onLookupFailed` so failed
 *   conflict lookups always open the full EntryEditor for review.
 */
export function usePtoApprovalGuard<TTarget extends ApprovalCandidate>({
  canApprove,
  busy,
  deps,
  isCurrentEntry,
  onApproved,
  onLookupFailed,
}: {
  canApprove: boolean;
  /** Unrelated writes currently in progress (excluding this hook's own lookup). */
  busy: boolean;
  /** Snapshots & route keys whose change invalidates pending checks and warnings. */
  deps: readonly unknown[];
  /** Confirms the entry is still present in current data with matching revision and "requested" status. */
  isCurrentEntry: (entry: PtoEntry) => boolean;
  onApproved: (target: TTarget) => void;
  onLookupFailed: (target: TTarget) => void;
}) {
  const [epoch, setEpoch] = useState(0);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [warning, setWarning] = useState<PendingWarning<TTarget> | null>(null);
  const versionRef = useRef(0);
  const checkingRef = useRef(false);
  const prevDepsRef = useRef(deps);

  const invalidate = useCallback(() => {
    versionRef.current++;
    setWarning(null);
    setEpoch((n) => n + 1);
  }, []);

  useOtherScreenChanges(invalidate);

  // Any change in tracked snapshots, staff, schedules, or route invalidates
  // in-flight lookups and previously computed confirmations.
  useLayoutEffect(() => {
    if (depsDiffer(prevDepsRef.current, deps)) {
      prevDepsRef.current = deps;
      versionRef.current++;
    }
  });
  useLayoutEffect(
    () => () => {
      versionRef.current++;
    },
    [],
  );

  // Synchronously dismiss stale confirmation before rendering.
  const staleWarning =
    warning !== null &&
    (!canApprove ||
      warning.epoch !== epoch ||
      depsDiffer(warning.deps, deps) ||
      !isCurrentEntry(warning.target.entry));
  if (staleWarning) setWarning(null);
  const activeWarning = staleWarning ? null : warning;

  function approve(target: TTarget) {
    if (checkingRef.current || busy || !canApprove) return;
    if (!isCurrentEntry(target.entry)) return;
    checkingRef.current = true;
    const capturedVersion = versionRef.current;
    const capturedEpoch = epoch;
    const capturedDeps = [...deps];
    setCheckingId(target.entry.id);
    void requestConflicts(target.entry)
      .then(({ shifts, own }) => {
        checkingRef.current = false;
        setCheckingId(null);
        if (capturedVersion !== versionRef.current) return;
        if (shifts.length > 0 || own) {
          setWarning({
            target,
            shifts,
            own,
            version: capturedVersion,
            epoch: capturedEpoch,
            deps: capturedDeps,
          });
          return;
        }
        onApproved(target);
      })
      .catch(() => {
        // Release our own checking guard BEFORE opening the full review editor.
        checkingRef.current = false;
        setCheckingId(null);
        if (capturedVersion === versionRef.current) onLookupFailed(target);
      });
  }

  const warningDialog: ReactNode = activeWarning ? (
    <Confirmation
      title={
        activeWarning.shifts.length
          ? `Approve time off with ${plural(activeWarning.shifts.length, "scheduled shift")}?`
          : "Approve overlapping time off?"
      }
      confirmLabel="Approve anyway"
      busyLabel="Approving…"
      busy={busy || checkingId !== null}
      onConfirm={() => {
        const current = activeWarning;
        setWarning(null);
        if (
          !canApprove ||
          current.version !== versionRef.current ||
          !isCurrentEntry(current.target.entry)
        )
          return;
        onApproved(current.target);
      }}
      onCancel={() => setWarning(null)}
    >
      <p>
        <strong>{activeWarning.target.employeeName}</strong> requested time off
        for {entryPeriod(activeWarning.target.entry)}.
      </p>
      {activeWarning.own && <p>{ownTimeOffConflict}</p>}
      {activeWarning.shifts.length > 0 &&
        renderShiftWarning(activeWarning.shifts)}
    </Confirmation>
  ) : null;

  return {
    checkingId,
    checking: checkingId !== null,
    hasWarning: activeWarning !== null,
    approve,
    invalidate,
    warningDialog,
  };
}
