import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { withAnswers } from "../availability/timeOffBars";
import {
  approvedWindows,
  requestBounds,
} from "../availability/intervalPreview";
import { useRecordChanges } from "../hooks/useOtherScreenChanges";
import type { AttentionSummary } from "../lib/attentionSignals";
import {
  affectedShifts,
  listPto,
  type AffectedShift,
  type PtoEntry,
} from "../lib/availabilityPto";
import { readCommandResult } from "../lib/ipc";
import { changesOnlyAvailability } from "../lib/operations";
import { coworkersImpact } from "./requestText";
import type { RequestRow } from "./useRequestDecisions";

/** Each waiting request needs its own check, so only the first ones get one. */
const CHECK_LIMIT = 12;

/** The same for every revision that asks for the same time. */
const requestKey = (entry: PtoEntry) =>
  [
    entry.id,
    entry.employee_id,
    entry.start_date,
    entry.end_date,
    entry.start_time,
    entry.end_time,
  ].join("|");

export interface RequestCheck {
  /** Null when the read failed. */
  readonly shifts: readonly AffectedShift[] | null;
  /** The Inbox shares this summary between the list and the decision pane. */
  readonly coworkers: string | null;
  /** Whether the requesting person already has overlapping approved time off.
   * Null when approved leave could not be read or is not checked here. */
  readonly hasOwnOverlap: boolean | null;
}

export function needsInboxCheck(check: RequestCheck | "skipped" | undefined) {
  return (
    check === "skipped" ||
    check?.shifts === null ||
    check?.coworkers === null ||
    check?.hasOwnOverlap === null
  );
}

interface CheckRead {
  readonly shifts: RequestCheck["shifts"];
  readonly approved: readonly PtoEntry[] | null;
}

async function approvedDuring(entries: readonly PtoEntry[]) {
  return listPto(
    {
      omit_notes: true,
      employee_id: null,
      filter: "active",
      ...requestBounds(entries, false),
    },
    "approved",
  )
    .then(readCommandResult)
    .catch(() => null);
}

type ShiftReads = Map<string, Promise<RequestCheck["shifts"]>>;

function shiftsFor(entry: PtoEntry, reads: ShiftReads) {
  const key = requestKey(entry);
  const known = reads.get(key);
  if (known) return known;
  const read = affectedShifts(entry).catch(() => {
    reads.delete(key);
    return null;
  });
  reads.set(key, read);
  return read;
}

/** Time off already loads surrounding entries. Only the Inbox needs a
 * separate read for approved leave. Own decisions are merged below. */
export function useRequestChecks(
  rows: readonly RequestRow[],
  inbox?: AttentionSummary,
  paused = false,
) {
  const hasInbox = Boolean(inbox);
  // A null result queues an explicit check, including beyond CHECK_LIMIT.
  const [checks, setChecks] = useState<ReadonlyMap<string, CheckRead | null>>(
    new Map(),
  );
  const shiftReads = useRef<ShiftReads>(new Map());
  const recheck = useCallback(() => {
    // Invalidate both completed results and any requests still in flight.
    shiftReads.current = new Map();
    setChecks(new Map());
  }, []);

  // A calendar move can only save after finding no shifts at the destination.
  // Reuse that check unless a refresh intervened or the saved window differs.
  function beginMoveCheck(destination: PtoEntry) {
    const reads = shiftReads.current;
    const key = requestKey(destination);
    return (saved: PtoEntry) => {
      if (hasInbox || reads !== shiftReads.current || requestKey(saved) !== key)
        return;
      const shifts: readonly AffectedShift[] = [];
      reads.set(key, Promise.resolve(shifts));
      setChecks((current) =>
        new Map(current).set(key, { shifts, approved: null }),
      );
    };
  }

  useRecordChanges((command, fromElsewhere) => {
    // This screen already has its own PTO decisions. A change that
    // started elsewhere can also change the approved coworkers.
    if (command === "update_roster_publication") return;
    // Time off refreshes the surrounding entries itself. Neither a local
    // availability edit nor a PTO decision changes the assigned shifts.
    if (
      !fromElsewhere &&
      (command === "update_pto_entry" ||
        (!hasInbox && changesOnlyAvailability(command)))
    )
      return;
    recheck();
  });

  const { unread, skipped, failures } = useMemo(() => {
    const unread: PtoEntry[] = [];
    const skipped = new Set<string>();
    const failures: string[] = [];
    let waiting = 0;
    for (const { entry, status } of rows) {
      if (status === "denied") continue;
      const key = requestKey(entry);
      const check = checks.get(key);
      // A request approved past the limit still needs its shifts moved.
      // Explicit checks (`check === null`) and completed checks stay unskipped on both surfaces.
      if (
        status === "requested" &&
        ++waiting > CHECK_LIMIT &&
        check === undefined
      ) {
        skipped.add(entry.id);
        continue;
      }
      if (!check) unread.push(entry);
      else if (!check.shifts || (hasInbox && !check.approved))
        failures.push(key);
    }
    return { unread, skipped, failures };
  }, [rows, hasInbox, checks]);

  useEffect(() => {
    if (paused || !unread.length) return;
    let canceled = false;
    const reads = shiftReads.current;
    async function load() {
      const [approved, shifts] = await Promise.all([
        hasInbox ? approvedDuring(unread) : null,
        Promise.all(unread.map((entry) => shiftsFor(entry, reads))),
      ]);
      if (canceled || reads !== shiftReads.current) return;
      setChecks((current) => {
        const next = new Map(current);
        unread.forEach((entry, i) =>
          next.set(requestKey(entry), { shifts: shifts[i]!, approved }),
        );
        return next;
      });
    }
    void load();
    return () => {
      canceled = true;
    };
  }, [unread, hasInbox, paused]);

  // The card and decision preview must see the same approvals, even
  // before a refresh finishes. Merge each shared read only once.
  const current = useMemo(() => {
    // The pending list can be much longer than any one approval read.
    // Keep an Undo or denial newer than the read from counting as leave.
    const overrides = new Map<string, number>();
    const approvals: PtoEntry[] = [];
    if (inbox) {
      for (const { entry } of rows) {
        if (entry.status === "approved") approvals.push(entry);
        else overrides.set(entry.id, entry.revision);
      }
    }
    const merged = new Map<
      readonly PtoEntry[],
      ReturnType<typeof approvedWindows<PtoEntry>>
    >();
    const result = new Map<string, RequestCheck>();
    for (const { entry, status } of rows) {
      const key = requestKey(entry);
      const check = checks.get(key);
      if (!check) continue;
      const { shifts, approved } = check;
      let coworkers: string | null = null;
      let hasOwnOverlap: boolean | null = null;
      if (inbox && approved && status !== "denied") {
        let windows = merged.get(approved);
        if (!windows) {
          windows = approvedWindows(
            withAnswers(
              approved.filter((p) => (overrides.get(p.id) ?? 0) < p.revision),
              approvals,
            ),
            (id) => inbox.staff.has(id),
          );
          merged.set(approved, windows);
        }
        const impact = coworkersImpact(entry, windows, inbox.staff);
        coworkers = impact.text;
        hasOwnOverlap = impact.hasOwnOverlap;
      }
      result.set(key, { shifts, coworkers, hasOwnOverlap });
    }
    return result;
  }, [checks, rows, inbox]);

  const checkFor = useCallback(
    (entry: PtoEntry): RequestCheck | "skipped" | undefined =>
      skipped.has(entry.id) ? "skipped" : current.get(requestKey(entry)),
    [current, skipped],
  );
  function queue(keys: readonly string[]) {
    setChecks((current) => {
      const next = new Map(current);
      for (const key of keys) next.set(key, null);
      return next;
    });
  }
  return {
    checkFor,
    beginMoveCheck,
    checkNow: (entry: PtoEntry) => queue([requestKey(entry)]),
    recheck,
    failed: failures.length > 0,
    retryFailed: () => queue(failures),
  };
}
