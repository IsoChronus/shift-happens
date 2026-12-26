import { useMemo } from "react";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { rangeWithYear } from "../lib/calendar";
import {
  assignmentsInRange,
  employeeLabel,
  labelPositionsBeside,
  type AssignmentIndex,
} from "../lib/board";
import { windowDate } from "../lib/localDate";
import type { ErrorCode, Weekday } from "../lib/ipc";
import { workweekRange } from "../lib/schedulingPolicy";
import {
  needsScheduleReload,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { staffLabels } from "../lib/staffLabels";
import { neighborReader } from "./besideShifts";
import type { NeighborSchedules, StripWeek } from "./boardWeeks";

const none: readonly Assignment[] = [];

/** Keep the open board's names, including an older name still on a shift.
 * Reserve those labels as shown so only the neighboring names can expand. */
function labelNeighbors(rows: readonly Assignment[], roster: AssignmentIndex) {
  if (
    rows.every(
      (a) =>
        !a.assigned_employee_id ||
        roster.employeeNames.get(a.assigned_employee_id) ===
          a.employee_display_name_snapshot,
    )
  )
    return rows;
  const reserved = new Map<string, string>();
  for (const [id, name] of roster.employeeNames) reserved.set(name, id);
  for (const a of roster.rows) {
    if (a.assigned_employee_id)
      reserved.set(employeeLabel(a), a.assigned_employee_id);
  }
  const labels = staffLabels(
    [],
    Array.from(reserved, ([name, id]) => ({
      assigned_employee_id: id,
      employee_display_name_snapshot: name,
    })),
    rows,
  );
  return rows.map((a) => {
    const id = a.assigned_employee_id;
    const name = a.employee_display_name_snapshot;
    if (!id || !name) return a;
    const current = roster.label(id, name);
    const shown =
      reserved.get(current) === id ? current : labels.label(id, name);
    return shown === name ? a : { ...a, roster_label: shown };
  });
}

export interface NeighborShifts {
  /** The neighboring schedules that reach into the strip. */
  readonly schedules: readonly Schedule[];
  /** Their shifts, by date. Read-only on this board. */
  readonly assignments: readonly Assignment[];
  /** Includes adjacent shifts needed for paid time, recovery and handoffs. */
  readonly payRows: readonly Assignment[];
  /** What a card of each of them says about where it is from. */
  readonly outsideText: ReadonlyMap<string, string>;
  /** Until this is true an empty day says nothing about the neighbor. */
  readonly ready: boolean;
  readonly error: string;
  readonly errorCode: ErrorCode | undefined;
  readonly reload: () => void;
}

/** A stale request needs a new schedule list before it can read the shifts. */
export function neighborRetry(
  { errorCode, reload }: Pick<NeighborShifts, "errorCode" | "reload">,
  onReloadNeighbors: (() => void) | null,
) {
  const outdated = needsScheduleReload(errorCode);
  return {
    onRetry: outdated && onReloadNeighbors ? onReloadNeighbors : reload,
    retryLabel: outdated ? "Reload schedules" : undefined,
    disabled: !onReloadNeighbors,
  };
}

/**
 * Loads the shifts of the neighboring schedules that the strip shows. When the
 * screen around it could not read them either, and says so, these are read
 * again as soon as that has worked.
 */
export function useNeighborShifts(
  weeks: readonly StripWeek[] | undefined,
  neighbors: NeighborSchedules,
  roster: AssignmentIndex,
  /** Null while the board refreshes its rest windows. Extend those once ready. */
  besideFailed: boolean | null,
  extraRange?: { first: string; last: string } | null,
  workweekStart?: Weekday,
): NeighborShifts {
  const { neighborWindows } = roster;
  const first = weeks?.[0]?.first ?? "";
  const last = weeks?.at(-1)?.last ?? "";
  // A recovery score or handoff can need a schedule entirely outside the
  // strip. Include the adjacent pay days when reading each selected schedule.
  // Fairness includes earlier paid hours in the first workweek, but only
  // from schedules already in the strip.
  const payStart =
    first && workweekStart ? workweekRange(first, workweekStart)?.start : first;
  const payFirst = first && windowDate(payStart ?? first, -1);
  const payLast = last && windowDate(last, 1);
  const from =
    extraRange && (!payFirst || extraRange.first < payFirst)
      ? extraRange.first
      : payFirst;
  const to =
    extraRange && extraRange.last > payLast ? extraRange.last : payLast;
  const sources = useMemo(
    () =>
      [...neighbors.previous, ...neighbors.next].filter(
        (s) =>
          (first !== "" && s.start_date <= last && s.end_date >= first) ||
          (extraRange &&
            s.start_date <= extraRange.last &&
            s.end_date >= extraRange.first),
      ),
    [neighbors, first, last, extraRange],
  );
  const schedules = useMemo(
    () => sources.filter((s) => s.start_date <= last && s.end_date >= first),
    [sources, first, last],
  );
  const key =
    sources.length && besideFailed !== null
      ? JSON.stringify([
          from,
          to,
          sources.map((s) => [s.id, s.revision]),
          besideFailed,
        ])
      : null;
  const read = useMemo(
    () => neighborReader(neighborWindows),
    [neighborWindows],
  );
  const query = useAsyncQuery(key, async () => {
    const lists = await Promise.all(sources.map((s) => read(s, from, to)));
    return lists
      .flatMap((window) => window.rows)
      .sort((a, b) =>
        a.schedule_date < b.schedule_date
          ? -1
          : a.schedule_date > b.schedule_date
            ? 1
            : 0,
      );
  });
  const outsideText = useMemo(
    () =>
      new Map(
        schedules.map((s) => [
          s.id,
          `Part of ${rangeWithYear(s.start_date, s.end_date)}`,
        ]),
      ),
    [schedules],
  );
  const ready = sources.length === 0 || query.currentData !== null;
  const payRows = useMemo(
    () =>
      query.currentData?.length
        ? labelNeighbors(
            labelPositionsBeside(roster.rows, query.currentData),
            roster,
          )
        : none,
    [query.currentData, roster],
  );
  const assignments = useMemo(
    () => assignmentsInRange(payRows, first, last),
    [payRows, first, last],
  );
  return useMemo(
    () => ({
      schedules,
      assignments,
      payRows,
      outsideText,
      ready,
      error: query.error,
      errorCode: query.errorCode,
      reload: query.reload,
    }),
    [
      schedules,
      assignments,
      payRows,
      outsideText,
      ready,
      query.error,
      query.errorCode,
      query.reload,
    ],
  );
}
