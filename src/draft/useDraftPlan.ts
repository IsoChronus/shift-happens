import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { AssignmentIndex } from "../lib/board";
import { describeError } from "../lib/errors";
import { rebuildSchedule, type RebuildResult } from "../lib/generation";
import { readCommandResult, unreachableResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import {
  restoreDraftSnapshot,
  savedRows,
  type HistoryState,
} from "../lib/scheduleEditor";
import {
  needsScheduleReload,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { plural } from "../lib/text";
import type { SavedEdit } from "../schedule/editSentence";
import {
  useAssignmentEdits,
  type EditFeedback,
} from "../schedule/useAssignmentEdits";
import { usePlanData } from "../schedule/usePlanData";
import { useWorkspaceOperation } from "../schedule/useWorkspaceOperation";

/** What a click asked of a shift. One click can lock many. */
interface AskedLock {
  locked: boolean;
  click: number;
}
type Locks = ReadonlyMap<string, AskedLock>;
const noLocks: Locks = new Map();
const noIds: ReadonlySet<string> = new Set();
const nothing = () => undefined;

/** The plan as it will be once the waiting clicks are saved. People whose
 * shifts stay the same keep their rows. */
function withLocks(roster: AssignmentIndex, wanted: Locks): AssignmentIndex {
  const differs = (row: Assignment) =>
    (wanted.get(row.id) ?? row).locked !== row.locked;
  const draw = (rows: readonly Assignment[]) =>
    rows.some(differs)
      ? rows.map((row) =>
          differs(row) ? { ...row, locked: !row.locked } : row,
        )
      : rows;
  const rows = draw(roster.rows);
  return {
    ...roster,
    rows,
    get: (id) => rows[roster.indexOf(id)],
    openRows: draw(roster.openRows),
    byPerson: new Map(
      [...roster.byPerson].map(([id, rows]) => [id, draw(rows)]),
    ),
  };
}

/** A saved draft on screen: which shifts are locked, and rebuilding the rest. */
export function useDraftPlan(
  scheduleId: string | null,
  /** Gets each rebuild, and null once the last one is undone. */
  onRebuilt: (result: RebuildResult | null) => void,
  initialSchedules: readonly Schedule[] | null | undefined,
) {
  const plan = usePlanData(scheduleId, nothing, nothing, initialSchedules);
  const { detail } = plan;
  const operation = useWorkspaceOperation(scheduleId ?? "", "");
  const [feedback, setFeedback] = useState<EditFeedback | null>(null);
  // Locking says what it did on the board. Other steps say it in the panel.
  const [spelledOut, setSpelledOut] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuilt, setRebuilt] = useState<RebuildResult | null>(null);
  // Clicks show at once and are saved one after another behind them.
  const [asked, setAsked] = useState(noLocks);
  const [askedRefresh, setAskedRefresh] = useState(plan.currentRefresh);
  // Undo here takes back the last click whole, and not what was changed before
  // this page.
  const [done, setDone] = useState<readonly string[]>([]);
  const clicks = useRef(0);
  const [seen, setSeen] = useState(scheduleId);
  if (seen !== scheduleId) {
    setSeen(scheduleId);
    setFeedback(null);
    setRebuilt(null);
    setAsked(noLocks);
    setAskedRefresh(plan.currentRefresh);
    setDone([]);
  }
  // Until the rebuilt shifts are read, the board shows the ones before them.
  const reading =
    rebuilt !== null &&
    detail !== null &&
    detail.schedule.revision < rebuilt.schedule.revision;
  const staleReloadRequired = Boolean(feedback?.failed && feedback.stale);
  const needsReload =
    staleReloadRequired || Boolean(plan.error) || (reading && !plan.loading);
  const canEdit =
    detail !== null &&
    !plan.loading &&
    !reading &&
    !plan.error &&
    !staleReloadRequired &&
    plan.currentRefresh !== null;
  // Retire queued optimistic clicks at the owner whenever a write fails, a
  // full-plan read fails or starts/completes a new refresh (including automatic
  // reloads or neighbor retries taking the full-read path), or a rebuild is
  // unread, so old clicks can never resurrect after a later successful read.
  const refreshChanged = plan.currentRefresh !== askedRefresh;
  if (refreshChanged) setAskedRefresh(plan.currentRefresh);
  const invalidated =
    Boolean(feedback?.failed || plan.error || reading) || refreshChanged;
  if (invalidated && asked.size > 0) setAsked(noLocks);
  const wanted = invalidated ? noLocks : asked;
  // Only undo a click from this visit, and only while it is the live head.
  const head = detail?.history.undo;
  const undo = head && head.entry_id === done.at(-1) ? head : null;
  function remember(history: HistoryState) {
    const id = history.undo?.entry_id;
    setDone((now) => (id ? [...now, id].slice(-history.undo_count) : []));
  }

  function saved(edits: readonly SavedEdit[]) {
    plan.applyEdits(edits);
    const last = edits.at(-1);
    if (!last) return;
    const replayed = last.command.kind === "replay";
    setSpelledOut(replayed);
    if (replayed) {
      if (undo?.action === "rebuild") {
        setRebuilt(null);
        onRebuilt(null);
      }
      setDone((now) => now.slice(0, -edits.length));
    } else if (
      last.outcome.schedule.revision !==
      last.command.request.expected_schedule_revision
    ) {
      remember(last.outcome.history);
    }
    const rows = edits.flatMap(({ outcome }) => savedRows(outcome));
    setAsked((now) => {
      const left = new Map(now);
      for (const { id, locked } of rows)
        if (left.get(id)?.locked === locked) left.delete(id);
      return left.size === now.size ? now : left;
    });
  }
  const edits = useAssignmentEdits({
    plan: detail,
    runOperation: operation.run,
    setFeedback,
    onSaved: (command, data) => {
      if (command.kind !== "add") saved([{ command, outcome: data }]);
    },
    onChanged: nothing,
    onChainSaved: saved,
    onRemoved: nothing,
    onAdvance: () => Promise.resolve(),
    onOutdated: plan.reload,
  });

  const rows = detail?.roster.rows;
  const waiting = useMemo(
    () =>
      rows?.filter(
        (row) => (wanted.get(row.id) ?? row).locked !== row.locked,
      ) ?? [],
    [rows, wanted],
  );
  // Once no write is in flight and every remaining queued click already matches
  // the committed row (e.g., toggling a second row twice while another row saved),
  // retire the no-op entries so a later reload cannot turn them into stale writes.
  if (!operation.busy && waiting.length === 0 && wanted.size > 0) {
    setAsked(noLocks);
  }
  const roster = useMemo(() => {
    if (!detail) return null;
    return waiting.length ? withLocks(detail.roster, wanted) : detail.roster;
  }, [detail, waiting, wanted]);

  const saveWaiting = useEffectEvent(() => {
    const clickOf = (row: Assignment) => wanted.get(row.id)?.click ?? 0;
    const next = waiting.reduce(
      (min, row) => Math.min(min, clickOf(row)),
      Infinity,
    );
    const together = waiting.filter((row) => clickOf(row) === next);
    edits.batchEdit(together, together[0]?.locked ? "unlock" : "lock");
  });
  const canSave = !operation.busy && canEdit && waiting.length > 0;
  useEffect(() => {
    if (canSave) saveWaiting();
  }, [canSave, waiting]);

  function setLocks(shifts: readonly Assignment[], locked: boolean) {
    if (!canEdit) return;
    const startOver = feedback?.failed;
    if (startOver) setFeedback(null);
    const click = (clicks.current += 1);
    setAsked((now) => {
      const next = new Map(startOver ? noLocks : now);
      for (const shift of shifts) next.set(shift.id, { locked, click });
      return next;
    });
  }

  function rebuild() {
    if (!detail || !canEdit || waiting.length > 0 || operation.busy) return;
    const { id, revision } = detail.schedule;
    void operation.run(async (isCurrent) => {
      setFeedback(null);
      setAsked(noLocks);
      setRebuilding(true);
      const failed = (message: string, stale: boolean) =>
        setFeedback({ message, stale, failed: true });
      try {
        const result = await rebuildSchedule({
          schedule_id: id,
          expected_schedule_revision: revision,
        });
        // Also when the page was left meanwhile, for the Schedule page.
        if (result.status === "success" || result.status === "no_change")
          onRebuilt(result.data);
        if (!isCurrent()) return;
        switch (result.status) {
          case "success":
          case "no_change":
            setRebuilt(result.data);
            if (result.status === "success") {
              remember(result.data.history);
              plan.reload();
              if (result.warnings?.length) {
                const message = result.warnings.map((w) => w.message).join(" ");
                setFeedback({
                  message,
                  stale: false,
                  failed: false,
                  needsAttention: true,
                });
                setSpelledOut(true);
              }
            }
            return;
          case "stale_revision":
          case "blocked":
          case "validation_error":
          case "failure":
            failed(
              describeError(result.error),
              needsScheduleReload(result.error.code),
            );
            return;
          case "canceled":
          case "requires_confirmation":
          case "requires_overwrite":
            failed("Reload this schedule before rebuilding it.", true);
            return;
          default:
            unreachableResult(result);
        }
      } catch (error) {
        if (isCurrent()) failed(errorText(error), true);
      } finally {
        setRebuilding(false);
      }
    });
  }

  const changed = useMemo(
    () =>
      rebuilt?.changes.length && !reading
        ? new Set(rebuilt.changes.map((change) => change.assignment_id))
        : noIds,
    [rebuilt, reading],
  );
  function takeBack() {
    if (!undo || !canEdit || operation.busy || waiting.length > 0) return;
    setFeedback(null);
    setAsked(noLocks);
    edits.replay(undo);
  }

  /** Restores a saved scenario snapshot by applying its exact assignment diffs. */
  function restoreSnapshot(
    label: string,
    assignmentsById: ReadonlyMap<string, string | null>,
  ) {
    if (!detail || !canEdit || waiting.length > 0 || operation.busy) return;
    void operation.run(async (isCurrent) => {
      setFeedback(null);
      setAsked(noLocks);
      setRebuilding(true);
      try {
        const changes = detail.roster.rows.flatMap((row) => {
          const wanted = assignmentsById.get(row.id);
          return wanted === undefined || wanted === row.assigned_employee_id
            ? []
            : [[row.id, wanted] as const];
        });
        if (!changes.length) {
          if (isCurrent()) {
            setSpelledOut(true);
            setFeedback({
              message: `${label} already matches this draft. No shifts changed.`,
              stale: false,
              failed: false,
            });
          }
          return;
        }
        const result = await restoreDraftSnapshot({
          schedule_id: detail.schedule.id,
          expected_schedule_revision: detail.schedule.revision,
          assignments: Object.fromEntries(changes),
        });
        const { applied, skipped, history } = readCommandResult(result);
        if (!isCurrent()) return;
        if (applied) {
          remember(history);
          setRebuilt(null);
          onRebuilt(null);
          plan.reload();
        }
        setSpelledOut(true);
        setFeedback({
          message: [
            applied
              ? `Restored ${label}. ${plural(applied, "shift")} updated.`
              : "No shifts changed.",
            skipped
              ? `${plural(skipped, "shift")} blocked by current rules.`
              : "",
            history.unavailable ? "Undo is unavailable." : "",
          ]
            .filter(Boolean)
            .join(" "),
          stale: false,
          failed: false,
          needsAttention: skipped > 0 || history.unavailable,
        });
      } catch (err) {
        if (isCurrent())
          setFeedback({
            message: `Could not finish restoring ${label}: ${errorText(err)}`,
            stale: true,
            failed: true,
          });
      } finally {
        setRebuilding(false);
      }
    });
  }

  /** Something is being saved, and each save changes the draft's revision. */
  const writing = operation.busy || waiting.length > 0;
  return {
    detail,
    /** The shifts with the waiting clicks already drawn. */
    roster,
    error: plan.error,
    currentRefresh: plan.currentRefresh,
    canEdit,
    needsReload,
    reload: () => {
      if (writing) return;
      setFeedback(null);
      setAsked(noLocks);
      plan.reload();
    },
    reloadNeighbors: () => {
      if (!writing && !plan.loading) plan.reloadNeighbors();
    },
    // A second click can match the last committed value while its opposite
    // is still being written. Keep the leave guard until both clicks settle.
    saving: waiting.length > 0 || (operation.busy && wanted.size > 0),
    writing,
    /** Something is being saved or read, so its result must be waited for. */
    busy: writing || plan.loading,
    rebuilding,
    feedback,
    /** What the last step did or left to know, to show in the panel. */
    note: spelledOut && feedback && !feedback.failed ? feedback.message : null,
    rebuilt,
    /** The shifts of the last rebuild are still being read. */
    reading,
    changed,
    toggle: (shift: Assignment) => setLocks([shift], !shift.locked),
    lockAll: (shifts: readonly Assignment[]) => setLocks(shifts, true),
    unlockAll: (shifts: readonly Assignment[]) => setLocks(shifts, false),
    rebuild,
    restoreSnapshot,
    canUndo: undo !== null,
    undoes: undo?.summary ?? undefined,
    takeBack,
  };
}
export type DraftPlan = ReturnType<typeof useDraftPlan>;
