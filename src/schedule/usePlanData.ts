import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { useRecordChanges } from "../hooks/useOtherScreenChanges";
import {
  indexAssignments,
  type AssignmentIndex,
  type NeighborIndex,
} from "../lib/board";
import { listEmployees } from "../lib/employees";
import {
  CommandError,
  getSettings,
  readCommandResult,
  type ErrorCode,
} from "../lib/ipc";
import { changesOnlyAvailability } from "../lib/operations";
import { errorText } from "../lib/recordFeedback";
import {
  getHistory,
  savedRows,
  type Head,
  type SavedRow,
} from "../lib/scheduleEditor";
import {
  listAssignments,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { policyFromSettings } from "../lib/schedulingPolicy";
import { shiftsBeside, windowsBeside } from "./besideShifts";
import { historySummary, type SavedEdit } from "./editSentence";

const noNeighbors: NeighborIndex["neighborWindows"] = new Map();

function historyNames(summary: Head["summary"] | undefined) {
  return !summary || typeof summary === "string"
    ? []
    : summary.filter(
        (part) => typeof part !== "string" && "assigned_employee_id" in part,
      );
}

function labelHead(head: Head | null, roster: AssignmentIndex) {
  if (!head) return null;
  return {
    ...head,
    summary: head.summary && historySummary(head.summary, roster),
  };
}

function readNeighbors(...args: Parameters<typeof windowsBeside>) {
  return windowsBeside(...args).then(
    (windows) => ({ windows, error: "" }),
    (error: unknown) => ({ windows: noNeighbors, error: errorText(error) }),
  );
}

function indexNeighbors(
  rows: readonly Assignment[],
  { windows, error }: Awaited<ReturnType<typeof readNeighbors>>,
) {
  return {
    index: { neighborWindows: windows, beside: shiftsBeside(rows, windows) },
    error,
  };
}

type InitialSchedules = () => readonly Schedule[] | undefined;

// History and schedule share a database snapshot. The potentially large
// assignment list is read outside the write coordinator at that revision.
// A neighboring schedule that cannot be read does not keep this one closed.
async function readEditor(
  scheduleId: string,
  signal: AbortSignal,
  initialSchedules: InitialSchedules,
) {
  const { schedule, ...history } = readCommandResult(
    await getHistory(scheduleId),
  );
  signal.throwIfAborted();
  const [rows, beside] = await Promise.all([
    listAssignments(scheduleId, undefined, schedule.revision).then(
      readCommandResult,
    ),
    readNeighbors(schedule, signal, { schedules: initialSchedules() }),
  ]);
  return { schedule, history, rows, beside: indexNeighbors(rows, beside) };
}

async function readPlan(
  scheduleId: string,
  signal: AbortSignal,
  initialSchedules: InitialSchedules,
) {
  const [editor, employees, settings] = await Promise.all([
    readEditor(scheduleId, signal, initialSchedules),
    listEmployees("active", null, "", { omit_notes: true }),
    getSettings(),
  ]);
  return {
    ...editor,
    staffingRevision: editor.schedule.revision,
    employees: readCommandResult(employees),
    policy: policyFromSettings(readCommandResult(settings)),
  };
}

type Plan = Awaited<ReturnType<typeof readPlan>>;
type LoadedPlan = Plan & {
  refresh: number;
  neighborRefresh: number;
};
type ShiftChange = Pick<LoadedPlan, "schedule" | "history">;

/** Compare needs the original names, before the board qualifies duplicates. */
export type ComparisonSource = Pick<LoadedPlan, "schedule" | "rows" | "policy">;

/** A workspace keeps the previous board visible during a reload. Candidate
 * decisions and validation must wait for the new roster and policy together. */
export function usePlanData(
  /** Null reads nothing. */
  scheduleId: string | null,
  onStart: () => void,
  onLoaded: (rows: readonly Assignment[]) => void,
  /** Null while the dashboard refreshes, undefined if unavailable. */
  schedules: readonly Schedule[] | null | undefined,
) {
  const [{ refresh, change }, setRequest] = useState<{
    refresh: number;
    change?: ShiftChange & { before: Schedule };
  }>({ refresh: 0 });
  const [neighborRefresh, setNeighborRefresh] = useState(0);
  const [loaded, setLoaded] = useState<LoadedPlan | null>(null);
  const [failure, setFailure] = useState<{
    scheduleId: string;
    refresh: number;
    message: string;
    code: ErrorCode | null;
  } | null>(null);
  // Keep a board during its own refresh only. Returning to it before the
  // next board loads must not make the previous revision ready again.
  if (loaded && loaded.schedule.id !== scheduleId) setLoaded(null);
  if (failure && failure.scheduleId !== scheduleId) setFailure(null);
  const started = useEffectEvent(onStart);
  const received = useEffectEvent(onLoaded);
  // Check the picker after history arrives. A draft may have just closed
  // and started a dashboard refresh. Edits alone must not reload the board.
  const listedSchedules = useEffectEvent(() => schedules ?? undefined);
  const reload = () => setRequest((last) => ({ refresh: last.refresh + 1 }));
  // A neighbor retry, copy or comparison also refreshes the dashboard.
  // Await that list without delaying independent reloads of the full plan.
  const reloadNeighbors = () => setNeighborRefresh((value) => value + 1);
  const neighborsOnly =
    loaded?.schedule.id === scheduleId &&
    loaded.refresh === refresh &&
    loaded.neighborRefresh !== neighborRefresh;
  const waitForList = neighborsOnly && schedules === null;
  const currentPlan = useEffectEvent(() => ({ base: loaded, neighborsOnly }));
  // A typed day off can save without moving a single shift. Invalidate
  // eligibility and time-off reads even when the schedule revision stays put.
  const [availabilityRevision, setAvailabilityRevision] = useState(0);
  useRecordChanges((command, fromElsewhere) => {
    if (fromElsewhere) reload();
    else if (changesOnlyAvailability(command))
      setAvailabilityRevision((value) => value + 1);
  });

  useEffect(() => {
    if (scheduleId === null || waitForList) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const { base, neighborsOnly } = currentPlan();
      if (base && neighborsOnly) {
        // Retain the open plan, including edits made during the read.
        const neighbors = await readNeighbors(base.schedule, signal, {
          known: base.beside.index.neighborWindows,
          schedules: listedSchedules(),
        });
        if (!signal.aborted)
          setLoaded((latest) =>
            latest?.schedule.id === scheduleId && latest.refresh === refresh
              ? {
                  ...latest,
                  beside: indexNeighbors(latest.rows, neighbors),
                  neighborRefresh,
                }
              : latest,
          );
        return;
      }
      started();
      try {
        // Adding or removing a shift can change row order and position labels.
        // Only reuse the board that supplied the edit, with no intervening reload.
        let plan: Plan | undefined;
        if (
          change &&
          base?.schedule === change.before &&
          base.refresh + 1 === refresh &&
          base.neighborRefresh === neighborRefresh
        ) {
          const { schedule, history } = change;
          // A stale or failed read falls through to the full editor reload.
          const rows = await listAssignments(
            schedule.id,
            undefined,
            schedule.revision,
          )
            .then(readCommandResult)
            .catch(() => null);
          if (signal.aborted) return;
          if (rows && currentPlan().base === base)
            plan = {
              ...base,
              schedule,
              history,
              rows,
              staffingRevision: schedule.revision,
              beside: indexNeighbors(rows, {
                windows: base.beside.index.neighborWindows,
                error: "",
              }),
            };
        }
        plan ??= await readPlan(scheduleId!, signal, () =>
          refresh === 0 && neighborRefresh === 0
            ? listedSchedules()
            : undefined,
        );
        if (signal.aborted) return;
        received(plan.rows);
        setLoaded({ ...plan, refresh, neighborRefresh });
        setFailure(null);
      } catch (error) {
        if (signal.aborted) return;
        const code = error instanceof CommandError ? error.code : null;
        // Preserve the currently mounted board on transient refresh failures
        // so scroll state and unsaved shift notes are not wiped out.
        setLoaded((current) =>
          code !== "not_found" && current?.schedule.id === scheduleId
            ? current
            : null,
        );
        setFailure({
          scheduleId: scheduleId!,
          refresh,
          message: errorText(error),
          code,
        });
      }
    }
    void load();
    return () => controller.abort();
  }, [scheduleId, refresh, change, neighborRefresh, waitForList]);

  const rows = loaded?.rows;
  const employees = loaded?.employees;
  const beside = loaded?.beside;
  const undo = loaded?.history.undo?.summary;
  const redo = loaded?.history.redo?.summary;
  const roster = useMemo(
    () =>
      rows && employees && beside
        ? indexAssignments(rows, employees, beside.index, [
            ...historyNames(undo),
            ...historyNames(redo),
          ])
        : null,
    [rows, employees, beside, undo, redo],
  );
  const detail = useMemo(
    () =>
      loaded?.schedule.id === scheduleId && roster
        ? {
            schedule: loaded.schedule,
            staffingRevision: loaded.staffingRevision,
            history: {
              ...loaded.history,
              undo: labelHead(loaded.history.undo, roster),
              redo: labelHead(loaded.history.redo, roster),
            },
            policy: loaded.policy,
            roster,
            besideError: loaded.beside.error,
          }
        : null,
    [loaded, roster, scheduleId],
  );

  /** Draws saved edits, in the order they were saved. */
  function applyEdits(edits: readonly SavedEdit[]) {
    // Edits return every changed slot in the transaction. Slot ordering and
    // weekday labels are immutable. Never replace a newer load with a late edit.
    setLoaded((current) => {
      if (!current) return current;
      let { schedule, history, staffingRevision } = current;
      const changed = new Map<string, SavedRow>();
      for (const { command, outcome: data } of edits) {
        if (
          schedule.id !== data.schedule.id ||
          schedule.revision !== command.request.expected_schedule_revision
        )
          continue;
        // A local note save or replay of that exact step leaves eligibility intact.
        const head = data.replay && history[data.replay.direction];
        const noteOnly =
          data.action?.kind === "note" ||
          (head?.action === "note" && head.entry_id === data.replay?.entry_id);
        ({ schedule, history } = data);
        if (!noteOnly) staffingRevision = schedule.revision;
        // Replaying several steps can apply a lock after changing a person or note.
        for (const row of savedRows(data)) {
          const earlier = changed.get(row.id);
          changed.set(row.id, earlier ? { ...earlier, ...row } : row);
        }
      }
      if (changed.size === 0) return current;
      const rows = current.rows.map((item) => {
        const saved = changed.get(item.id);
        return saved ? { ...item, ...saved } : item;
      });
      return { ...current, schedule, staffingRevision, history, rows };
    });
  }

  // Saving the name or notes and finalizing both clear editor history
  // without changing a shift. Unchanged saves bypass this update.
  function applyLifecycle(schedule: Schedule, historyUnavailable?: boolean) {
    setLoaded((current) =>
      current?.schedule.id === schedule.id &&
      current.schedule.revision < schedule.revision
        ? {
            ...current,
            schedule,
            // An immediate draft-to-draft update here can only be a name
            // or note save. It clears history but leaves eligibility intact.
            staffingRevision:
              current.schedule.status === "draft" &&
              schedule.status === "draft" &&
              current.schedule.revision + 1 === schedule.revision
                ? current.staffingRevision
                : schedule.revision,
            history: {
              undo: null,
              redo: null,
              step_ids: [],
              undo_count: 0,
              redo_count: 0,
              unavailable: historyUnavailable ?? current.history.unavailable,
            },
          }
        : current,
    );
  }

  const ready =
    detail !== null &&
    loaded?.refresh === refresh &&
    loaded.neighborRefresh === neighborRefresh;
  function reloadRows(
    { schedule, history }: ShiftChange,
    expectedRevision = loaded?.schedule.revision,
  ) {
    if (
      !ready ||
      !loaded ||
      loaded.beside.error ||
      loaded.schedule.id !== schedule.id ||
      loaded.schedule.revision !== expectedRevision ||
      schedule.revision <= loaded.schedule.revision
    )
      return reload();
    setRequest((last) => ({
      refresh: last.refresh + 1,
      change: { before: loaded.schedule, schedule, history },
    }));
  }
  // The caller can go on to another schedule after one could not be read.
  const failed = failure?.scheduleId === scheduleId ? failure : null;
  return {
    detail,
    // Compare uses only this plan's rows and policy, never its neighbors.
    comparisonSource: (ready || neighborsOnly) && loaded ? loaded : undefined,
    currentRefresh: ready
      ? refresh + neighborRefresh + availabilityRevision
      : null,
    loading: scheduleId !== null && !ready && failed?.refresh !== refresh,
    error: failed?.message ?? "",
    errorCode: failed?.code ?? null,
    reload,
    reloadRows,
    reloadNeighbors,
    applyEdits,
    applyLifecycle,
  };
}
