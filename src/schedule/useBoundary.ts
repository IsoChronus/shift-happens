import { appendToGroup } from "../lib/grouping";
import { useMemo } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours } from "../lib/duration";
import { dayAndTime } from "../lib/handoffWeeks";
import { desktopInvoke } from "../lib/ipc";
import { moveDate } from "../lib/localDate";
import type { Assignment, Schedule } from "../lib/schedules";
import {
  paidOnce,
  shortRestMinutes,
  stretchEnd,
  workweekRange,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { staffLabels } from "../lib/staffLabels";
import type { NeighborSide } from "./boardWeeks";

export type RunKind = "work" | "night" | "long";
export function countsForRun(a: Assignment, kind: RunKind) {
  if (kind === "night") return a.shift_night_snapshot;
  if (kind === "long")
    return (
      a.shift_paid_minutes_snapshot + a.shift_lunch_minutes_snapshot >= 12 * 60
    );
  return true;
}
type Edge = {
  shifts: Shift[];
  runs: Record<string, Record<RunKind, number>>;
};

type Shift = Pick<
  Assignment,
  | "schedule_id"
  | "assigned_employee_id"
  | "employee_display_name_snapshot"
  | "employee_first_name_snapshot"
  | "employee_last_name_snapshot"
  | "roster_label"
  | "schedule_date"
  | "actual_start_datetime"
  | "actual_end_datetime"
  | "shift_paid_minutes_snapshot"
  | "shift_recovery_snapshot"
  | "assignment_source"
> &
  Partial<Pick<Assignment, "id">>;

/** A missing choice uses the sole final. An empty id explicitly clears it. */
export type NeighborChoices = Partial<Record<NeighborSide, string>>;

interface NeighborSelection {
  choices: NeighborChoices | undefined;
  onChoose: (side: NeighborSide, id: string) => void;
}

function useNeighbor(
  options: readonly Schedule[],
  side: NeighborSide,
  { choices, onChoose }: NeighborSelection,
) {
  const choice = choices?.[side];
  const selected =
    choice === undefined && options.length === 1
      ? options[0]
      : options.find((s) => s.id === choice);
  const { currentData, loading, error, errorCode, reload } = useCommandQuery(
    selected ? `${selected.id}:${selected.revision}` : null,
    () =>
      desktopInvoke<Edge>("get_boundary_shifts", {
        request: {
          schedule: { id: selected?.id, expected_revision: selected?.revision },
          previous: side === "previous",
        },
      }),
  );
  return {
    options,
    selected,
    onChoose: (id: string) => onChoose(side, id),
    edge: currentData,
    loading,
    error,
    errorCode,
    reload,
  };
}
export type Neighbor = ReturnType<typeof useNeighbor>;

function crossingRuns(
  schedule: Schedule,
  rows: readonly Assignment[],
  before: Edge | null,
  after: Edge | null,
  names: ReadonlyMap<string, string>,
) {
  const result: {
    employeeId: string;
    name: string;
    kind: RunKind;
    count: number;
    start: string;
    end: string;
  }[] = [];
  if (!before && !after) return result;
  const grouped = new Map<string, Map<string, Record<RunKind, boolean>>>();
  for (const a of rows) {
    const id = a.assigned_employee_id;
    if (!id || a.open_shift || (!before?.runs[id] && !after?.runs[id]))
      continue;
    const days = grouped.get(id) ?? new Map<string, Record<RunKind, boolean>>();
    const day = days.get(a.schedule_date) ?? {
      work: true,
      night: false,
      long: false,
    };
    day.night ||= countsForRun(a, "night");
    day.long ||= countsForRun(a, "long");
    days.set(a.schedule_date, day);
    grouped.set(id, days);
  }
  const first = schedule.start_date,
    last = schedule.end_date;
  for (const [id, days] of grouped) {
    const name = names.get(id) ?? "Employee";
    for (const kind of ["work", "night", "long"] as const) {
      const previous = before?.runs[id]?.[kind] ?? 0;
      const next = after?.runs[id]?.[kind] ?? 0;
      if (previous && days.get(first)?.[kind]) {
        let end = first,
          count = previous + 1;
        while (end < last && days.get(moveDate(end, 1))?.[kind]) {
          end = moveDate(end, 1);
          count++;
        }
        // A short draft can be part of a single run spanning both finals.
        const tail = end === last ? next : 0;
        result.push({
          employeeId: id,
          name,
          kind,
          count: count + tail,
          start: moveDate(first, -previous),
          end: moveDate(end, tail),
        });
        if (tail) continue;
      }
      if (next && days.get(last)?.[kind]) {
        let start = last,
          count = next + 1;
        while (start > first && days.get(moveDate(start, -1))?.[kind]) {
          start = moveDate(start, -1);
          count++;
        }
        result.push({
          employeeId: id,
          name,
          kind,
          count,
          start,
          end: moveDate(last, next),
        });
      }
    }
  }
  return result.sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
}

function analyze(
  schedule: Schedule,
  rows: readonly Assignment[],
  previous: Edge | null,
  next: Edge | null,
  policy: SchedulingPolicy,
) {
  const alerts: {
    readonly assignmentId: string | undefined;
    readonly text: string;
  }[] = [];
  const weeks = new Map<
    string,
    Map<
      string,
      { employeeId: string; name: string; draft: number; final: number }
    >
  >();
  if (!previous && !next) return { alerts, weeks, runs: [] };
  const before = previous?.shifts;
  const after = next?.shifts;
  // Draft shifts are added first. Keep that label across runs, rest alerts
  // and weekly totals even if a final captured an older name.
  const labels = staffLabels([], rows, before ?? [], after ?? []);
  const names = new Map<string, string>();
  const first = workweekRange(schedule.start_date, policy.workweekStart);
  const last = workweekRange(schedule.end_date, policy.workweekStart);
  if (before && first && first.start < schedule.start_date)
    weeks.set(first.start, new Map());
  if (after && last && last.endInclusive > schedule.end_date)
    weeks.set(last.start, new Map());
  const grouped = new Map<string, Shift[]>();
  // A shared week contains at most six draft dates. The seventh can
  // overlap an overnight shift in that week and change its paid minutes.
  const startLimit = moveDate(schedule.start_date, 6) || schedule.end_date;
  const endLimit = moveDate(schedule.end_date, -6) || schedule.start_date;
  const edgeRows = rows.filter(
    (a) => a.schedule_date <= startLimit || a.schedule_date >= endLimit,
  );
  const paid = paidOnce<Shift>(
    weeks.size ? [...edgeRows, ...(before ?? []), ...(after ?? [])] : [],
  );
  function add(a: Shift) {
    const id = a.assigned_employee_id;
    if (!id) return;
    if (!names.has(id)) {
      const display = a.roster_label ?? a.employee_display_name_snapshot;
      names.set(id, display ? labels.label(id, display) : "Employee");
    }
    appendToGroup(grouped, id, a);
    const week =
      first &&
      a.schedule_date >= first.start &&
      a.schedule_date <= first.endInclusive
        ? first
        : last;
    if (
      !week ||
      a.schedule_date < week.start ||
      a.schedule_date > week.endInclusive
    )
      return;
    const totals = weeks.get(week.start);
    if (!totals) return;
    const item = totals.get(id) ?? {
      employeeId: id,
      name: names.get(id)!,
      draft: 0,
      final: 0,
    };
    item[a.schedule_id === schedule.id ? "draft" : "final"] += paid(a);
    totals.set(id, item);
  }
  edgeRows.forEach(add);
  before?.forEach(add);
  after?.forEach(add);
  // Only the draft rows carry IDs. Two finals can have a short gap
  // across a one-day draft, with no draft assignment to open.
  function checkRest(
    prior: Shift,
    current: Shift,
    name: string,
    generatedOnly = false,
  ) {
    if (prior.schedule_id === current.schedule_id) return;
    const rest = shortRestMinutes(prior, current, policy);
    if (rest === null) return;
    const manual =
      prior.assignment_source === "manual" ||
      current.assignment_source === "manual";
    const gap = generatedOnly ? "between generated shifts" : "rest";
    alerts.push({
      assignmentId: prior.id ?? current.id,
      text: `${name}, ${formatHours(rest)} ${gap} from ${dayAndTime(prior.actual_end_datetime)} to ${dayAndTime(current.actual_start_datetime)} (at least ${formatHours(policy.minimumRestMinutes)}${manual ? ", placed by hand" : ""})`,
    });
  }
  for (const [id, items] of grouped) {
    if (items.length < 2) continue;
    const name = names.get(id)!;
    // A manual double must not turn a generated shift's short rest into a
    // manual override just because it was listed first.
    items.sort(
      (a, b) =>
        a.actual_start_datetime.localeCompare(b.actual_start_datetime) ||
        Number(a.assignment_source === "manual") -
          Number(b.assignment_source === "manual"),
    );
    let latest: Shift | undefined;
    let generated: Shift | undefined;
    // Only compare shifts from different rosters. Expire old entries when
    // another roster is visited, even for a large group of parallel slots.
    const active = new Map<string, Shift[]>();
    for (const current of items) {
      for (const [plan, shifts] of active) {
        if (plan === current.schedule_id || !shifts.length) continue;
        const overlaps = shifts.filter(
          (s) => s.actual_end_datetime > current.actual_start_datetime,
        );
        active.set(plan, overlaps);
        for (let i = overlaps.length - 1; i >= 0; i--) {
          const prior = overlaps[i]!;
          alerts.push({
            assignmentId: prior.id ?? current.id,
            text: `${name}, two shifts at once from ${dayAndTime(current.actual_start_datetime)} to ${dayAndTime(prior.actual_end_datetime < current.actual_end_datetime ? prior.actual_end_datetime : current.actual_end_datetime)}`,
          });
        }
      }
      appendToGroup(active, current.schedule_id, current);
      if (latest) checkRest(latest, current, name);
      // Show manual overrides as well as the generated-only gaps that
      // validation would report if the rosters were a single schedule.
      if (current.assignment_source === "generated") {
        if (generated && generated !== latest)
          checkRest(generated, current, name, true);
        generated = stretchEnd(generated, current, policy);
      }
      latest = stretchEnd(latest, current, policy);
    }
  }
  const runs = crossingRuns(schedule, rows, previous, next, names);
  return { alerts, weeks, runs };
}

/**
 * What the final schedules right before and after this one change: rest, runs
 * and weekly hours across the edges. A single neighbor on a side is included by
 * itself, otherwise the manager chooses one.
 */
export function useBoundary(
  schedule: Schedule,
  schedules: readonly Schedule[],
  assignments: readonly Assignment[],
  policy: SchedulingPolicy,
  selection: NeighborSelection,
) {
  const finals = schedules.filter(
    (s) => s.status === "final" && !s.archived_at && s.id !== schedule.id,
  );
  const dayBefore = moveDate(schedule.start_date, -1);
  const dayAfter = moveDate(schedule.end_date, 1);
  const previous = useNeighbor(
    finals.filter((s) => s.end_date === dayBefore),
    "previous",
    selection,
  );
  const next = useNeighbor(
    finals.filter((s) => s.start_date === dayAfter),
    "next",
    selection,
  );
  const { alerts, weeks, runs } = useMemo(
    () => analyze(schedule, assignments, previous.edge, next.edge, policy),
    [schedule, assignments, previous.edge, next.edge, policy],
  );
  const threshold = policy.weeklyOvertimeThresholdMinutes;
  const isOvertime = (t: { draft: number; final: number }) =>
    t.draft + t.final > threshold;
  const over = new Set<string>();
  for (const totals of weeks.values())
    for (const item of totals.values())
      if (isOvertime(item)) over.add(item.employeeId);
  return {
    previous,
    next,
    alerts,
    weeks,
    runs,
    longRuns: runs.filter(
      (r) => r.kind === "work" && r.count > policy.maxConsecutiveWorkdays,
    ).length,
    overtime: over.size,
    isOvertime,
    hasEdge: !!(previous.edge || next.edge),
    /** What was compared, for a sentence such as "No short rest between …". */
    sides:
      previous.edge && next.edge
        ? "the schedules"
        : previous.edge
          ? "this schedule and the one before"
          : "this schedule and the one after",
    checking: previous.loading || next.loading,
  };
}
export type Boundary = ReturnType<typeof useBoundary>;
