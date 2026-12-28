import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link } from "react-router";
import { BackIcon } from "../components/icons";
import { LoadingLine } from "../components/LoadingLine";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import {
  hasPendingLeave,
  useWindowDraft,
  useWriteGuard,
} from "../hooks/useWindowDraft";
import { announce, useAnnouncement } from "../lib/announce";
import { isOpen, type AssignmentIndex } from "../lib/board";
import { hasPrimaryModifier, isTypingTarget } from "../lib/dialogFocus";
import { formatHours } from "../lib/duration";
import { listEmployees } from "../lib/employees";
import {
  commandOutcome,
  generateSchedule,
  getGenerationReadiness,
  type GenerationResult,
  type RebuildResult,
} from "../lib/generation";
import { getSettings, readCommandResult, type AppError } from "../lib/ipc";
import type { PeriodWeeks } from "../lib/periods";
import { errorText } from "../lib/recordFeedback";
import {
  deleteSchedule,
  getCurrentSchedule,
  planChoiceDetails,
  scheduleHref,
  setCurrentSchedule,
  updateSchedule,
  type Schedule,
} from "../lib/schedules";
import { policyFromSettings } from "../lib/schedulingPolicy";
import { shortNames } from "../lib/shortNames";
import { staffLabels } from "../lib/staffLabels";
import { nameError, plural } from "../lib/text";
import { MenuChevron, Popover } from "../Popover";
import { registerDraft } from "../typeIt/opener";
import {
  Confirmation,
  LoadError,
  RecordFeedback,
  RecordNameField,
} from "../RecordControls";
import {
  habitWeeks,
  openPeriods,
  ownName,
  periodLabelWithYear,
  periodOf,
  planLabel,
  startHref,
  startReason,
  type Period,
} from "../year/yearPlan";
import { FatalDetails } from "./BuildNotes";
import { DatesMenu } from "./DatesMenu";
import { DraftBoard, DraftOpenInspector } from "./DraftBoard";
import { boardLength, nameFor, validPeriod } from "./draftText";
import { computeDraftMetrics, type DraftSnapshot } from "./draftMetrics";
import { LockPanel } from "./LockPanel";
import {
  forgetUnkept,
  rememberUnkept,
  useIsUnkept,
  useUnkeptDrafts,
} from "./unkeptDrafts";
import { useDraftPlan } from "./useDraftPlan";
import { WhatGoesIn } from "./WhatGoesIn";

const noSchedules: readonly Schedule[] = [];
const noChangedIds: ReadonlySet<string> = new Set();

/** Count setup shifts and the work that rebuilding or discarding would lose. */
function draftSummary(roster: AssignmentIndex | null) {
  if (!roster) return { planned: undefined, lost: null };
  let planned = 0;
  let locked = 0;
  let byHand = 0;
  let notes = 0;
  for (const row of roster.rows) {
    if (row.coverage_item_id !== null) planned++;
    if (row.locked) locked++;
    if (row.assignment_source === "manual") byHand++;
    if (row.notes) notes++;
  }
  const parts = [
    ...(locked ? [plural(locked, "locked shift")] : []),
    ...(byHand
      ? [plural(byHand, "change made by hand", "changes made by hand")]
      : []),
    ...(notes ? [plural(notes, "note")] : []),
  ];
  if (parts.length === 0) return { planned, lost: null };
  const last = parts.pop()!;
  const all = parts.length ? `${parts.join(", ")} and ${last}` : last;
  return {
    planned,
    lost: `${all} ${locked + byHand + notes === 1 ? "is" : "are"} lost.`,
  };
}

type Asking = { schedule: Schedule; lost: string } & (
  { kind: "discard" } | { kind: "rebuild"; period: Period }
);

/** State of one draft. The page stays open when another draft is shown, and
 * that one starts with `none`. A new build sets it for the draft it opens.
 * Another draft can show for a moment before that one, so this only drops what
 * was set for the draft that was left. */
function useStateOf<T>(shownId: string | null, none: T) {
  const [kept, setKept] = useState({ id: shownId, value: none });
  const [seen, setSeen] = useState(shownId);
  if (seen !== shownId) {
    setSeen(shownId);
    if (kept.id === seen) setKept({ id: shownId, value: none });
  }
  return [
    kept.id === shownId ? kept.value : none,
    (value: T, id = shownId) => setKept({ id, value }),
  ] as const;
}

/** A list opened at the lower edge of the panel would open out of sight. */
function showOpenedLists(side: HTMLElement) {
  const show = ({ target }: Event) => {
    if (target instanceof HTMLDetailsElement && target.open)
      target.scrollIntoView({ block: "nearest" });
  };
  // This event does not bubble.
  side.addEventListener("toggle", show, true);
  return () => side.removeEventListener("toggle", show, true);
}

/**
 * Builds a new schedule and rebuilds a draft around its locked shifts.
 *
 * `/?open=generate` starts with the first open dates, `start` and `end` name
 * others, and `id` shows a saved draft. A built draft is saved at once. Until
 * it is kept or discarded it is listed as undecided (see unkeptDrafts), so it
 * can be left and found again.
 */
export function DraftPage({
  params,
  schedules,
  schedulesLoading,
  error,
  onReload,
  onGenerated,
  onRebuilt,
  go,
}: {
  params: URLSearchParams;
  /** Null until they are read. */
  schedules: readonly Schedule[] | null;
  schedulesLoading: boolean;
  /** Why the schedules could not be read. */
  error: string;
  onReload: () => void;
  onGenerated: (result: GenerationResult) => void;
  /** Gets each rebuild, and null once the last one is undone. */
  onRebuilt: (result: RebuildResult | null) => void;
  /** Leaves an address without asking about edits this page has handled. */
  go: (path: string, replace?: boolean) => Promise<void>;
}) {
  const today = useLocalToday();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  const working = useRef(false);

  // ---------- Which draft and which dates ----------
  // Discarded and replaced drafts stay in the list until it is read again.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const list = useMemo(
    () => schedules?.filter((s) => !gone.has(s.id)) ?? noSchedules,
    [schedules, gone],
  );
  const waiting = useUnkeptDrafts(list);
  const [start, end] = [params.get("start"), params.get("end")];
  const startNew = params.get("new") === "1";
  const asked =
    start && end && validPeriod({ start, end }) ? { start, end } : null;
  const implicitUnkept =
    !startNew && !params.get("id")
      ? asked
        ? waiting.find(
            (s) => s.start_date === asked.start && s.end_date === asked.end,
          )
        : waiting[0]
      : undefined;
  const shownId = params.get("id") ?? implicitUnkept?.id ?? null;
  useEffect(() => registerDraft(shownId), [shownId]);
  const plan = useDraftPlan(
    shownId,
    onRebuilt,
    schedulesLoading ? null : schedules && !error ? list : undefined,
  );
  const [built, setBuilt] = useState<GenerationResult | null>(null);
  const shownBuilt = built?.schedule.id === shownId ? built : null;
  const shown =
    plan.detail?.schedule ??
    shownBuilt?.schedule ??
    list.find((s) => s.id === shownId) ??
    null;
  const closed = shown && (shown.status !== "draft" || shown.archived_at);
  // One that was final once is kept as a record, so nothing is left to decide.
  const unkept = useIsUnkept(shownId);
  const undecided = unkept && !closed && !shown?.finalized_once;
  const mode = shownId === null ? "setup" : undecided ? "fresh" : "ordinary";

  const settings = useCommandQuery("draft", getSettings);
  const policy = plan.detail?.policy ?? policyFromSettings(settings.data ?? []);
  const { workweekStart } = policy;
  const settled = schedules !== null && (settings.data || settings.error);
  const others = useMemo(
    () => list.filter((s) => s.id !== shownId),
    [list, shownId],
  );
  const suggested = useMemo(() => {
    if (!settled) return null;
    const [open] = openPeriods(
      others,
      today,
      habitWeeks(others),
      workweekStart,
    );
    return open ? { start: open.start, end: open.end } : null;
  }, [settled, others, today, workweekStart]);
  // The dates being built, before there is a draft for them.
  const [target, setTarget] = useState<Period | null>(null);
  const period =
    target ??
    (shown ? periodOf(shown) : shownId === null ? (asked ?? suggested) : null);

  // ---------- What goes in ----------
  const check = useAsyncQuery(
    mode !== "ordinary" && period ? `${period.start}/${period.end}` : null,
    async () =>
      commandOutcome(await getGenerationReadiness(period!.start, period!.end)),
    250,
  );
  // Tells people apart whose names are alike. Without it the lists show the
  // names that come with the check.
  const staff = useCommandQuery(mode === "ordinary" ? null : "active", () =>
    listEmployees("active", null, "", { omit_notes: true }),
  );
  const names = useMemo(
    () => shortNames(staffLabels(staff.data ?? []).employees()),
    [staff.data],
  );
  useOtherScreenChanges(() => {
    check.reload();
    staff.reload();
    settings.reload();
  });
  const ready = check.stale || check.error ? null : (check.data?.data ?? null);

  // ---------- Doing something ----------
  const [doing, setDoing] = useState<"build" | "keep" | "discard" | null>(null);
  const [failure, setFailure] = useStateOf<AppError | string | null>(
    shownId,
    null,
  );
  const [leftBehind, setLeftBehind] = useStateOf(shownId, "");
  const [asking, setAsking] = useStateOf<Asking | null>(shownId, null);
  const [customName, setCustomName] = useStateOf<string | null>(shownId, null);
  const [makeCurrent, setMakeCurrent] = useStateOf(shownId, true);
  const [snapshots, setSnapshots] = useStateOf<readonly DraftSnapshot[]>(
    shownId,
    [],
  );
  const [removedSnapshot, setRemovedSnapshot] = useStateOf<{
    snapshot: DraftSnapshot;
    index: number;
  } | null>(shownId, null);
  const [compareId, setCompareId] = useStateOf<string | null>(shownId, null);
  const [restoreConfirm, setRestoreConfirm] = useStateOf<DraftSnapshot | null>(
    shownId,
    null,
  );
  const [sideTab, setSideTab] = useStateOf<"locks" | "readiness">(
    `${shownId ?? ""}:${mode}`,
    "locks",
  );
  const [inspectedOpenId, setInspectedOpenId] = useStateOf<string | null>(
    shownId,
    null,
  );
  const inspectedOpen = useMemo(() => {
    if (!inspectedOpenId || !plan.roster) return null;
    const found = plan.roster.get(inspectedOpenId);
    return found && isOpen(found) ? found : null;
  }, [inspectedOpenId, plan.roster]);
  // Pending lock clicks change neither staffing nor the comparison metrics.
  const savedRoster = plan.detail?.roster;
  const liveMetrics = useMemo(
    () =>
      savedRoster
        ? computeDraftMetrics(
            savedRoster.rows,
            plan.detail?.policy,
            savedRoster.employeesById,
          )
        : null,
    [savedRoster, plan.detail?.policy],
  );
  const activeSnapshot = useMemo(
    () => snapshots.find((s) => s.id === compareId) ?? null,
    [snapshots, compareId],
  );
  const snapshotDiffIds = useMemo(() => {
    if (!activeSnapshot || !savedRoster) return null;
    const diff = new Set<string>();
    for (const row of savedRoster.rows) {
      const wanted = activeSnapshot.assignmentsById.get(row.id);
      if (wanted !== undefined && wanted !== row.assigned_employee_id) {
        diff.add(row.id);
      }
    }
    return diff;
  }, [activeSnapshot, savedRoster]);
  const restoreStats = useMemo(() => {
    if (!restoreConfirm || !plan.roster) return null;
    let changed = 0;
    let lockedToUnlock = 0;
    for (const row of plan.roster.rows) {
      if (!restoreConfirm.assignmentsById.has(row.id)) continue;
      const wantedEmp = restoreConfirm.assignmentsById.get(row.id) ?? null;
      const currentEmp = row.open_shift ? null : row.assigned_employee_id;
      if (wantedEmp !== currentEmp) {
        changed += 1;
        if (row.locked) lockedToUnlock += 1;
      }
    }
    return { changed, lockedToUnlock };
  }, [restoreConfirm, plan.roster]);
  // Show strictly snapshot diffs when comparing a snapshot, and rebuild changes on Live.
  const highlightedChanges = activeSnapshot
    ? (snapshotDiffIds ?? noChangedIds)
    : plan.changed;

  function saveSnapshot() {
    if (!plan.roster || !liveMetrics || snapshots.length >= 3) return;
    const labels = ["Plan A", "Plan B", "Plan C"];
    const used = new Set(snapshots.map((s) => s.label));
    const label =
      labels.find((l) => !used.has(l)) ?? `Plan ${snapshots.length + 1}`;
    const snap: DraftSnapshot = {
      id: `${Date.now()}-${snapshots.length}`,
      label,
      ...liveMetrics,
      assignmentsById: new Map(
        plan.roster.rows.map((r) => [r.id, r.assigned_employee_id]),
      ),
    };
    setRemovedSnapshot(null);
    setSnapshots([...snapshots, snap]);
    setCompareId(snap.id);
  }
  function removeSnapshot(id: string) {
    const index = snapshots.findIndex((s) => s.id === id);
    if (index < 0) return;
    const removed = snapshots[index]!;
    setSnapshots(snapshots.filter((s) => s.id !== id));
    setRemovedSnapshot({ snapshot: removed, index });
    if (compareId === id) setCompareId(null);
  }
  function undoRemoveSnapshot() {
    if (!removedSnapshot || snapshots.length >= 3) return;
    const next = [...snapshots];
    next.splice(
      Math.min(removedSnapshot.index, next.length),
      0,
      removedSnapshot.snapshot,
    );
    setSnapshots(next);
    setCompareId(removedSnapshot.snapshot.id);
    setRemovedSnapshot(null);
  }
  // Each save changes the draft's revision, so the draft can't be removed or
  // replaced before the last one.
  const held = doing !== null || plan.busy;
  const canReloadNeighbors = !held && !schedulesLoading;
  function reloadNeighbors() {
    if (!canReloadNeighbors || !shownId || working.current || hasPendingLeave())
      return;
    // A resumed draft can otherwise move to a different waiting draft and
    // lose its typed name and snapshots if this one leaves the list.
    if (!params.has("id")) void go(`/?open=generate&id=${shownId}`, true);
    onReload();
    plan.reloadNeighbors();
  }
  const { planned, lost: workLost } = useMemo(
    () => draftSummary(plan.roster),
    [plan.roster],
  );
  // A saved draft that can't be read may hold anything.
  const lost =
    !plan.roster && shownId !== null
      ? "Anything changed in it is lost."
      : [
          workLost,
          shown?.notes && "The schedule notes are lost.",
          // Revisiting a draft can bring back warning decisions saved on
          // the board. Neither the shifts nor the draft revision show them.
          mode === "fresh" &&
            !shownBuilt &&
            "Any accepted warnings and their notes are lost.",
        ]
          .filter(Boolean)
          .join(" ");

  async function work(
    kind: "build" | "keep" | "discard",
    task: () => Promise<void>,
  ) {
    if (working.current) return;
    working.current = true;
    setDoing(kind);
    setFailure(null);
    setLeftBehind("");
    try {
      await task();
    } catch (cause) {
      setFailure(errorText(cause));
    } finally {
      working.current = false;
      setDoing(null);
    }
  }
  /** Delete only the version reviewed before the prompt or the new build. */
  async function remove({ id, revision }: Schedule) {
    const result = await deleteSchedule(id, revision, true);
    if (result.status === "stale_revision") {
      setAsking(null);
      plan.reload();
      throw new Error(
        "The draft changed after you reviewed it. Review the changes before discarding it.",
      );
    }
    readCommandResult(result);
    setGone((now) => new Set(now).add(id));
  }

  /** Builds a draft for these dates, in place of an undecided one. */
  function build(dates: Period, old: Schedule | null = null) {
    void work("build", async () => {
      setTarget(dates);
      titleRef.current?.focus();
      try {
        const outcome = commandOutcome(
          await generateSchedule({
            name: nameFor(dates),
            start_date: dates.start,
            end_date: dates.end,
            make_current: false,
            expected_current_setting_revision: null,
          }),
        );
        if (outcome.error) {
          setFailure(outcome.error);
          check.reload();
          return;
        }
        const result = outcome.data;
        // Also when the page was left meanwhile, so the draft is not lost.
        rememberUnkept(result.schedule.id);
        const removed =
          old !== null &&
          (await remove(old).then(
            () => true,
            (cause: unknown) => {
              setLeftBehind(
                `The earlier draft could not be removed. It is still in All schedules. ${errorText(cause)}`,
                result.schedule.id,
              );
              return false;
            },
          ));
        onGenerated(result);
        setBuilt(result);
        if (old !== null) {
          setCustomName(customName, result.schedule.id);
          setMakeCurrent(makeCurrent, result.schedule.id);
        }
        const { assigned_count, assignment_count } = result;
        announce(
          `Draft built. ${assigned_count} of ${assignment_count} shifts filled.`,
        );
        if (mounted.current)
          await go(`/?open=generate&id=${result.schedule.id}`, true);
        if (removed && old) forgetUnkept(old.id);
      } finally {
        setTarget(null);
      }
    });
  }
  function changeDates(dates: Period) {
    if (working.current || held) return;
    setFailure(null);
    if (mode === "setup") void go(startHref(dates), true);
    else if (mode === "fresh" && shown) {
      if (lost)
        setAsking({ kind: "rebuild", period: dates, schedule: shown, lost });
      else build(dates, shown);
    }
  }
  function discard(schedule: Schedule) {
    void work("discard", async () => {
      await remove(schedule);
      setBuilt(null);
      setCustomName(null);
      onReload();
      announce("Draft discarded.");
      if (mounted.current) await go(startHref(periodOf(schedule)), true);
      forgetUnkept(schedule.id);
      setAsking(null);
    });
  }
  const savedName = shown?.name ?? "";
  const name = customName ?? savedName;
  const nameChanged = name.trim() !== savedName;
  const keepNameProblem = nameError(name, "Schedule name");
  // Changing the dates carries the typed name into the replacement draft.
  const discardLoss = nameChanged
    ? [lost, "Your unsaved name change is lost."].filter(Boolean).join(" ")
    : lost;
  function keep() {
    if (!shown) return;
    if (keepNameProblem) {
      setFailure(keepNameProblem);
      return;
    }
    void work("keep", async () => {
      const { id } = shown;
      try {
        if (nameChanged) {
          const result = await updateSchedule(
            id,
            shown.revision,
            name.trim(),
            shown.notes,
          );
          if (result.status === "stale_revision") {
            throw new Error(
              "The draft changed. Check the saved name before trying again.",
            );
          }
          readCommandResult(result);
        }
        if (makeCurrent) {
          const current = readCommandResult(await getCurrentSchedule());
          if (current.kind !== "current" || current.schedule.id !== id)
            readCommandResult(
              await setCurrentSchedule(id, current.setting_revision),
            );
        }
      } catch (cause) {
        // The name may be saved already, which changes the draft's revision.
        plan.reload();
        throw cause;
      }
      if (mounted.current) await go(scheduleHref(id));
      forgetUnkept(id);
    });
  }

  // ---------- Around it ----------
  const building = doing === "build";
  useWriteGuard(doing !== null, "the draft", !!failure || !!leftBehind);
  useWriteGuard(
    plan.writing,
    "changes to the draft shifts",
    plan.feedback?.failed || plan.feedback?.needsAttention,
  );
  useWindowDraft(unkept && nameChanged, "the name of the new schedule");
  // The board stays editable on both tabs. Only failures have their own notice.
  useAnnouncement(
    plan.feedback?.failed ? null : plan.feedback?.message,
    "polite",
    plan.feedback,
  );
  const undoDraft = useEffectEvent((event: KeyboardEvent) => {
    if (
      held ||
      closed ||
      !plan.canUndo ||
      !plan.canEdit ||
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      !hasPrimaryModifier(event) ||
      event.shiftKey ||
      event.key.toLowerCase() !== "z" ||
      isTypingTarget(event.target)
    )
      return;
    event.preventDefault();
    plan.takeBack();
  });
  useEffect(() => {
    mounted.current = true;
    titleRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => undoDraft(event);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      mounted.current = false;
    };
  }, []);
  // The buttons at the top change with the state, and may take focus along.
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || !active.checkVisibility())
      titleRef.current?.focus();
  }, [mode, shownId, asking]);

  // ---------- The board ----------
  const [chosenWeeks, setChosenWeeks] = useState<PeriodWeeks | null>(null);
  const fits =
    period && boardLength(period, workweekStart, policy.twoWeekAnchorDate);
  // A long draft is paged through, like the board on the Schedule page.
  const pages = mode === "ordinary" || fits === null;
  const weeks = (pages ? chosenWeeks : null) ?? fits ?? 4;

  const title = mode === "ordinary" ? "Lock and rebuild" : "New schedule";
  const ownWords = shown && ownName(shown);
  const detail = useMemo(
    () => shownId && planChoiceDetails(list).get(shownId),
    [list, shownId],
  );
  const replaced =
    asking && [planLabel(asking.schedule), detail].filter(Boolean).join(" · ");
  const wanted = ready?.planned_slot_count;
  const outOfStep =
    mode === "fresh" &&
    !building &&
    !check.loading &&
    planned !== undefined &&
    wanted !== undefined &&
    wanted !== planned;
  // A setup problem the check found would only fail again.
  const setupBlockedReason =
    ready && ready.planned_slot_count === 0
      ? "Add weekly coverage needs before building a draft."
      : ready && ready.active_employee_count === 0
        ? "Add at least one active person before building a draft."
        : null;
  const cannotBuild = !ready || check.loading || setupBlockedReason !== null;

  let main: ReactNode;
  if (building)
    main = (
      <LoadingLine text="Building and saving the draft… Keep this window open." />
    );
  else if (mode === "setup")
    main = (
      <EmptyBoard
        period={period}
        hasOthers={others.length > 0}
        missingShifts={ready !== null && ready.planned_slot_count === 0}
        missingStaff={ready !== null && ready.active_employee_count === 0}
      />
    );
  else if (closed)
    main = (
      <div className="notice notice-warn">
        <p>
          This schedule is {shown.archived_at ? "archived" : "final"}, so it
          cannot be rebuilt.
        </p>
      </div>
    );
  else if (plan.detail && plan.roster)
    main = (
      <DraftBoard
        key={plan.detail.schedule.id}
        schedule={plan.detail.schedule}
        others={others}
        roster={plan.roster}
        policy={plan.detail.policy}
        weeks={weeks}
        onWeeks={pages ? setChosenWeeks : undefined}
        changed={highlightedChanges}
        today={today}
        busy={doing !== null || (plan.busy && !plan.saving)}
        besideFailed={!!plan.detail.besideError}
        onReloadNeighbors={canReloadNeighbors ? reloadNeighbors : null}
        onToggle={plan.toggle}
        inspectedOpenId={inspectedOpen?.id ?? null}
        onInspectOpen={setInspectedOpenId}
      />
    );
  else if (plan.error)
    main = (
      <>
        <LoadError
          message={`This schedule could not be loaded. ${plan.error}`}
          onRetry={plan.reload}
        />
        {/* An undecided draft would only open again, and Discard is above.
            Neither is true once it was deleted in All schedules. */}
        {(mode === "ordinary" || (schedules !== null && !shown)) && (
          <Link className="btn self-start" to="/?open=generate">
            Start a new schedule
          </Link>
        )}
      </>
    );
  else main = <LoadingLine text="Loading the draft…" />;

  if (!period && mode === "setup")
    main = error ? (
      <LoadError
        message={`The schedules could not be loaded. ${error}`}
        onRetry={onReload}
      />
    ) : settled ? (
      <p>
        No start date could be suggested.{" "}
        <Link to={startHref({ start: today, end: today })}>
          Choose dates starting today
        </Link>
      </p>
    ) : (
      <LoadingLine text="Finding the first open dates…" />
    );

  return (
    <section
      className="page page-workspace draft-page"
      aria-labelledby="page-title"
      aria-busy={doing !== null || plan.rebuilding}
    >
      <header className="draft-top">
        <Link
          className="btn"
          to={
            mode === "ordinary" && shownId
              ? scheduleHref(shownId)
              : "/schedules"
          }
        >
          <BackIcon />
          {mode === "ordinary" ? "Schedule" : "Schedules"}
        </Link>
        <h1 id="page-title" ref={titleRef} tabIndex={-1}>
          {title}
        </h1>
        {mode !== "ordinary" && (
          <span className="draft-stage-cue">
            {mode === "setup" ? "1. Dates & readiness" : "2. Review & keep"}
          </span>
        )}
        {mode === "fresh" && <span className="tag tag-warn">Unkept draft</span>}
        {mode === "ordinary" ? (
          period && (
            <p className="draft-which">
              <b className="display">{periodLabelWithYear(period)}</b>
              {ownWords && ` ${ownWords}`}
              {detail && ` · ${detail}`}
            </p>
          )
        ) : (
          <>
            {period && (
              <DatesMenu
                period={period}
                suggested={suggested}
                replaces={mode === "fresh"}
                disabled={held}
                onPick={changeDates}
              />
            )}
            {period && (schedules || detail) && (
              <span className="draft-meta-group">
                {schedules && (
                  <span className="muted draft-reason">
                    {startReason(period, others, today)}
                  </span>
                )}
                {detail && <span className="draft-which">{detail}</span>}
              </span>
            )}
          </>
        )}
        <div className="draft-end">
          {shown && !building && !closed && liveMetrics && (
            <Popover
              className={`btn${activeSnapshot ? " is-active" : ""}`}
              align="right"
              disabled={held}
              panelLabel="Compare session snapshots"
              panelClassName="draft-compare-popover"
              label={
                <>
                  {activeSnapshot
                    ? `Diff vs ${activeSnapshot.label}`
                    : snapshots.length > 0
                      ? `Compare (${snapshots.length})`
                      : "Compare"}
                  <MenuChevron />
                </>
              }
            >
              <div data-popover-keep-open className="draft-compare-body">
                <p className="fine-print">
                  Save session-only snapshots before rebuilding to highlight
                  which shifts changed.
                </p>
                {snapshots.length > 0 && (
                  <div className="draft-compare-list">
                    <button
                      type="button"
                      className={`pill${compareId === null ? " is-selected" : ""}`}
                      aria-pressed={compareId === null}
                      onClick={() => setCompareId(null)}
                    >
                      Live
                    </button>
                    {snapshots.map((snap) => {
                      const active = snap.id === compareId;
                      return (
                        <span key={snap.id} className="draft-snap-chip">
                          <button
                            type="button"
                            className={`pill${active ? " is-selected" : ""}`}
                            aria-pressed={active}
                            onClick={() =>
                              setCompareId(active ? null : snap.id)
                            }
                          >
                            {snap.label}
                          </button>
                          <button
                            type="button"
                            className="draft-snap-del"
                            aria-label={`Remove ${snap.label}`}
                            onClick={() => removeSnapshot(snap.id)}
                          >
                            ×
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
                {activeSnapshot && snapshotDiffIds && (
                  <div className="draft-compare-diff">
                    <p>
                      Highlighting diffs vs <b>{activeSnapshot.label}</b>:{" "}
                      {plural(
                        snapshotDiffIds.size,
                        "shift differs",
                        "shifts differ",
                      )}
                      . Open {activeSnapshot.openCount} →{" "}
                      {liveMetrics.openCount}, OT{" "}
                      {formatHours(activeSnapshot.overtimeMinutes)} →{" "}
                      {formatHours(liveMetrics.overtimeMinutes)}.
                    </p>
                    <div className="cluster">
                      {snapshotDiffIds.size > 0 && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={held}
                          onClick={() => setRestoreConfirm(activeSnapshot)}
                        >
                          Restore {activeSnapshot.label}…
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        onClick={() => setCompareId(null)}
                      >
                        Exit compare
                      </button>
                    </div>
                  </div>
                )}
                <div className="cluster">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={snapshots.length >= 3 || held}
                    onClick={saveSnapshot}
                  >
                    + Save snapshot
                    {snapshots.length > 0 ? ` (${snapshots.length}/3)` : ""}
                  </button>
                  {removedSnapshot && snapshots.length < 3 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      onClick={undoRemoveSnapshot}
                    >
                      Undo remove {removedSnapshot.snapshot.label}
                    </button>
                  )}
                </div>
              </div>
            </Popover>
          )}
          {mode === "setup" ? (
            <button
              type="button"
              className="btn btn-primary"
              aria-disabled={building || cannotBuild}
              title={setupBlockedReason ?? undefined}
              onClick={() => {
                if (period && !cannotBuild) build(period);
              }}
            >
              {building ? "Building…" : "Build the draft"}
            </button>
          ) : mode === "fresh" ? (
            <>
              <button
                type="button"
                className="btn"
                aria-disabled={held || !shown}
                onClick={() => {
                  if (held || !shown) return;
                  if (discardLoss)
                    setAsking({
                      kind: "discard",
                      schedule: shown,
                      lost: discardLoss,
                    });
                  else discard(shown);
                }}
              >
                {doing === "discard" ? "Discarding…" : "Discard"}
              </button>
              <Popover
                className="btn btn-primary"
                align="right"
                disabled={held || !shown}
                panelLabel="Keep draft options"
                panelClassName="draft-keep-popover"
                label={
                  <>
                    {doing === "keep" ? "Keeping…" : "Keep this draft"}
                    <MenuChevron />
                  </>
                }
              >
                <div data-popover-keep-open className="draft-keep-fields">
                  <RecordNameField
                    label="Schedule name"
                    disabled={doing !== null}
                    value={name}
                    onChange={(next) => {
                      setFailure(null);
                      setCustomName(next);
                    }}
                  />
                  {keepNameProblem && (
                    <p className="field-error">{keepNameProblem}</p>
                  )}
                  <div className="fluent-row">
                    <div>
                      <strong id="draft-current">
                        Make this my current schedule
                      </strong>
                      <span className="fine-print">
                        Opens it by default on the Schedule page.
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={makeCurrent}
                      disabled={doing !== null}
                      aria-labelledby="draft-current"
                      className="fluent-switch"
                      onClick={() => setMakeCurrent(!makeCurrent)}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={held || !shown || Boolean(keepNameProblem)}
                  onClick={() => {
                    if (!held) keep();
                  }}
                >
                  {doing === "keep" ? "Keeping…" : "Save & keep draft"}
                </button>
              </Popover>
            </>
          ) : (
            shownId && (
              <Link className="btn" to={scheduleHref(shownId)}>
                Done
              </Link>
            )
          )}
        </div>
      </header>
      {implicitUnkept && mode === "fresh" && (
        <div className="notice notice-info notice-inline">
          <p>
            Resumed your unkept draft for{" "}
            <strong>{periodLabelWithYear(periodOf(implicitUnkept))}</strong>.
          </p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void go("/?open=generate&new=1", true)}
          >
            Start different dates
          </button>
        </div>
      )}
      {mode === "setup" && waiting.length > 0 && (
        <div className="notice notice-info notice-inline">
          <p>You have {plural(waiting.length, "unkept draft")} waiting.</p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              void go(
                `/?open=generate&id=${encodeURIComponent(waiting[0]!.id)}`,
                true,
              )
            }
          >
            Resume unkept draft
          </button>
        </div>
      )}
      {activeSnapshot && snapshotDiffIds && (
        <div className="notice notice-info notice-inline">
          <p>
            Highlighting{" "}
            <strong>
              {plural(
                snapshotDiffIds.size,
                "shift differing",
                "shifts differing",
              )}
            </strong>{" "}
            from {activeSnapshot.label} (board still shows Live).
          </p>
          <div className="cluster">
            {snapshotDiffIds.size > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={held}
                onClick={() => setRestoreConfirm(activeSnapshot)}
              >
                Restore {activeSnapshot.label}…
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => setCompareId(null)}
            >
              Exit compare
            </button>
          </div>
        </div>
      )}
      {typeof failure === "string" && <Failure message={failure} />}
      {failure && typeof failure === "object" && (
        <FatalDetails error={failure} />
      )}
      {leftBehind && <Failure message={leftBehind} />}
      {unkept && nameChanged && !undecided && (
        <label className="notice notice-warn">
          This schedule can no longer be renamed here. Copy your unsaved name
          before leaving.
          <input readOnly value={name} aria-label="Unsaved schedule name" />
        </label>
      )}
      <RecordFeedback
        feedback={plan.feedback}
        busy={held}
        onReload={plan.reload}
        reloadLabel="Reload the draft"
        errorsOnly
      />
      {plan.note && <p className="status-line">{plan.note}</p>}
      {plan.detail && !closed && plan.error && (
        <LoadError
          message={`This draft could not be refreshed. ${plan.error}`}
          retryLabel="Reload the draft"
          disabled={held}
          onRetry={plan.reload}
        />
      )}
      {plan.detail && !closed && (error || plan.detail.besideError) && (
        <LoadError
          message={
            error
              ? `The list of schedules could not be refreshed. ${error}`
              : `The schedules beside this draft could not be read. A short rest before or after it may not show. ${plan.detail.besideError}`
          }
          onRetry={reloadNeighbors}
          retryLabel="Reload schedules"
          disabled={!canReloadNeighbors}
        />
      )}
      {outOfStep && (
        <div className="notice notice-warn">
          <p>
            The setup now asks for {plural(wanted, "shift")}. This draft has{" "}
            {planned}.
          </p>
          <button
            type="button"
            className="btn btn-sm"
            aria-disabled={held}
            onClick={() => changeDates(period!)}
          >
            Build it again
          </button>
        </div>
      )}
      {closed ? (
        main
      ) : (
        <div
          className={`draft-body is-w${weeks}${
            mode === "setup"
              ? " is-setup"
              : mode === "fresh"
                ? " is-fresh"
                : mode === "ordinary"
                  ? " is-rebuild"
                  : ""
          }`}
        >
          <aside className="draft-side" ref={showOpenedLists}>
            {inspectedOpen && plan.detail && plan.roster && !building ? (
              <DraftOpenInspector
                schedule={plan.detail.schedule}
                roster={plan.roster}
                shift={inspectedOpen}
                warnings={
                  plan.reading
                    ? undefined
                    : (plan.rebuilt ?? shownBuilt)?.warnings
                }
                policy={plan.detail.policy}
                busy={doing !== null || (plan.busy && !plan.saving)}
                candidateRefresh={held ? null : plan.currentRefresh}
                fresh={mode === "fresh"}
                onReload={plan.reload}
                onToggle={plan.toggle}
                onClose={() => setInspectedOpenId(null)}
              />
            ) : (
              <>
                {shown && !building && mode === "fresh" && (
                  <div
                    className="segmented draft-side-tabs"
                    role="group"
                    aria-label="Draft workbench panel"
                  >
                    <button
                      type="button"
                      aria-pressed={sideTab === "locks"}
                      onClick={() => setSideTab("locks")}
                    >
                      Lock &amp; rebuild
                    </button>
                    <button
                      type="button"
                      aria-pressed={sideTab === "readiness"}
                      onClick={() => setSideTab("readiness")}
                    >
                      Readiness
                    </button>
                  </div>
                )}
                {(mode === "setup" ||
                  building ||
                  (mode === "fresh" && sideTab === "readiness")) && (
                  <div className="draft-in">
                    <WhatGoesIn
                      ready={ready}
                      names={names}
                      error={check.stale ? null : (check.data?.error ?? null)}
                      message={check.error}
                      loading={!ready && check.loading}
                      checking={check.loading}
                      onRetry={check.reload}
                    />
                  </div>
                )}
                {shown &&
                  !building &&
                  (mode !== "fresh" || sideTab === "locks") && (
                    <div className="draft-do">
                      <LockPanel
                        plan={plan}
                        busy={held}
                        built={shownBuilt}
                        first={
                          mode === "fresh" &&
                          !plan.rebuilt &&
                          plan.detail?.history.undo_count === 0
                        }
                        today={today}
                        issuesHref={`${scheduleHref(shown.id)}&open=issues`}
                        ordinary={mode === "ordinary"}
                        fresh={mode === "fresh"}
                        overtimeMinutes={liveMetrics?.overtimeMinutes}
                      />
                    </div>
                  )}
              </>
            )}
          </aside>
          <div className="draft-main">{main}</div>
        </div>
      )}
      {restoreConfirm && restoreStats && (
        <Confirmation
          title={`Restore ${restoreConfirm.label}?`}
          danger={restoreStats.lockedToUnlock > 0}
          confirmLabel={`Restore ${restoreConfirm.label}`}
          busy={held}
          onCancel={() => setRestoreConfirm(null)}
          onConfirm={() => {
            const snap = restoreConfirm;
            setRestoreConfirm(null);
            plan.restoreSnapshot(snap.label, snap.assignmentsById);
          }}
        >
          <p>
            This updates{" "}
            <strong>{plural(restoreStats.changed, "shift")}</strong> to match{" "}
            {restoreConfirm.label}
            {restoreStats.lockedToUnlock > 0
              ? ` and unlocks ${plural(restoreStats.lockedToUnlock, "locked shift")} that changed since that snapshot`
              : ""}
            .
          </p>
          <p className="fine-print">
            Rule warnings on restored shifts are acknowledged automatically, and
            shifts blocked by current staff rules are skipped. You can undo
            right after with Ctrl+Z unless the undo limit is reached.
          </p>
        </Confirmation>
      )}
      {asking && shown && (
        <Confirmation
          title={
            asking.kind === "discard"
              ? "Discard this draft?"
              : "Build a new draft in its place?"
          }
          danger
          busy={doing === "discard"}
          confirmLabel={
            asking.kind === "discard" ? "Discard draft" : "Build a new draft"
          }
          busyLabel="Discarding…"
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            if (asking.kind === "discard") return discard(asking.schedule);
            setAsking(null);
            build(asking.period, asking.schedule);
          }}
        >
          <p>
            {asking.kind === "discard"
              ? `The draft for ${replaced} is deleted.`
              : `The new draft for ${periodLabelWithYear(asking.period)} replaces the draft for ${replaced}.`}{" "}
            {asking.lost} This cannot be undone.
          </p>
          {typeof failure === "string" && <Failure message={failure} />}
        </Confirmation>
      )}
    </section>
  );
}

function Failure({ message }: { message: string }) {
  useAnnouncement(message, "assertive");
  return <p className="notice notice-error">{message}</p>;
}

/** Where the draft appears once it is built. */
function EmptyBoard({
  period,
  hasOthers,
  missingShifts,
  missingStaff,
}: {
  period: Period | null;
  hasOthers: boolean;
  missingShifts: boolean;
  missingStaff: boolean;
}) {
  const blocked = missingShifts || missingStaff;
  return (
    <div className="draft-empty">
      <p>
        <strong>
          {blocked ? "Setup needed before building." : "Nothing is built yet."}
        </strong>
      </p>
      {blocked ? (
        <>
          <p>
            {missingShifts && missingStaff
              ? "Add weekly coverage needs and at least one active staff member before building a draft."
              : missingShifts
                ? "Add weekly coverage needs for these dates before building a draft."
                : "Add at least one active person before building a draft."}
          </p>
          <div className="cluster draft-empty-actions">
            {missingShifts && (
              <Link className="btn btn-sm" to="/positions-coverage">
                Open Coverage &amp; positions
              </Link>
            )}
            {missingStaff && (
              <Link className="btn btn-sm" to="/employees">
                Open Staff
              </Link>
            )}
          </div>
        </>
      ) : (
        <p>
          {period &&
            `The draft for ${periodLabelWithYear(period)} appears here. `}
          It is saved while you decide
          {hasOthers && ", and your other schedules stay as they are"}.
        </p>
      )}
    </div>
  );
}
