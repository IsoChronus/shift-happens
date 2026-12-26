import {
  assignmentsInRange,
  labelPositionsBeside,
  shiftsByPerson,
  type AssignmentWindow,
  type NeighborIndex,
} from "../lib/board";
import { readCommandResult } from "../lib/ipc";
import { daysBetween, moveDate, windowDate } from "../lib/localDate";
import {
  listAssignmentsBetween,
  listSchedules,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { neighboringSchedules } from "./boardWeeks";

/** Use only rows from the requested schedule revision. The board can
 * extend either end of an eligibility read without fetching it again. */
async function readNeighborWindow(
  plan: Schedule,
  from: string,
  to: string,
  known?: AssignmentWindow,
): Promise<AssignmentWindow> {
  const first = from < plan.start_date ? plan.start_date : from;
  const last = to > plan.end_date ? plan.end_date : to;
  const revision = plan.revision;
  const read = (start: string, end: string) =>
    listAssignmentsBetween(plan, start, end).then(readCommandResult);
  if (
    known?.revision !== revision ||
    known.last < first ||
    known.first > last
  ) {
    return { revision, first, last, rows: await read(first, last) };
  }
  if (first === known.first && last === known.last) return known;
  const middle = assignmentsInRange(known.rows, first, last);
  const [before, after] = await Promise.all([
    first < known.first ? read(first, moveDate(known.first, -1)) : [],
    last > known.last ? read(moveDate(known.last, 1), last) : [],
  ]);
  const rows =
    before.length || after.length ? [...before, ...middle, ...after] : middle;
  return { first, last, revision, rows };
}

/** Keep one window per schedule within this board load. Toggling a lens or
 * returning to a shorter strip can use part of a larger read. */
export function neighborReader(base?: NeighborIndex["neighborWindows"]) {
  const windows = new Map(base);
  return async (plan: Schedule, first: string, last: string) => {
    const known = windows.get(plan.id);
    const next = await readNeighborWindow(plan, first, last, known);
    if (
      windows.get(plan.id) === known &&
      (next.revision !== known?.revision ||
        next.first < known.first ||
        next.last > known.last)
    )
      windows.set(plan.id, next);
    return next;
  };
}

// A two-week cap can need 13 days on either side plus one operational
// day for shared pay on shifts spanning midnight.
const payWindowDays = 14;

/** Extend beyond the pay window only for an uninterrupted workday run. */
async function alongEdge(
  schedules: readonly Schedule[],
  edge: string,
  step: -1 | 1,
  read: ReturnType<typeof neighborReader>,
  signal?: AbortSignal,
) {
  const windows = new Map<string, AssignmentWindow>();
  const near = moveDate(edge, step);
  if (!near) return windows;
  for (let span = payWindowDays; ; span *= 2) {
    signal?.throwIfAborted();
    const far = windowDate(edge, step * span);
    const first = step === 1 ? near : far;
    const last = step === 1 ? far : near;
    const reached = schedules.filter(
      (s) => s.end_date >= first && s.start_date <= last,
    );
    const slices = await Promise.all(reached.map((s) => read(s, first, last)));
    for (const [index, s] of reached.entries())
      windows.set(s.id, slices[index]!);
    if (
      !reached.some((s) => s.start_date <= far && s.end_date >= far) ||
      Math.abs(daysBetween(edge, far)) < span
    )
      break;
    const days = new Map<string, Set<string>>();
    for (const { rows } of windows.values()) {
      for (const row of rows) {
        const person = row.assigned_employee_id;
        if (!person || row.open_shift) continue;
        const worked = days.get(person) ?? new Set<string>();
        worked.add(row.schedule_date);
        days.set(person, worked);
      }
    }
    if (![...days.values()].some((worked) => worked.size === span)) break;
  }
  return windows;
}

export async function windowsBeside(
  schedule: Schedule,
  signal?: AbortSignal,
  {
    known,
    schedules,
  }: {
    known?: NeighborIndex["neighborWindows"];
    schedules?: readonly Schedule[] | undefined;
  } = {},
): Promise<NeighborIndex["neighborWindows"]> {
  // History may already be newer than the dashboard that chose the plan.
  const { previous, next } = neighboringSchedules(
    schedules?.some(
      (plan) => plan.id === schedule.id && plan.revision === schedule.revision,
    )
      ? schedules
      : readCommandResult(await listSchedules()),
    schedule,
    payWindowDays,
  );
  const read = neighborReader(known);
  const [before, after] = await Promise.all([
    alongEdge(previous, schedule.start_date, -1, read, signal),
    alongEdge(next, schedule.end_date, 1, read, signal),
  ]);
  return new Map([...before, ...after]);
}

export function shiftsBeside(
  current: readonly Assignment[],
  windows: NeighborIndex["neighborWindows"],
) {
  const rows = [...windows.values()].flatMap((w) => w.rows);
  return shiftsByPerson(labelPositionsBeside(current, rows));
}
