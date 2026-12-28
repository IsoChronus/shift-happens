import { useNavigate } from "react-router";
import type { AssignmentIssue } from "./lib/validation";
import { boardCoverage } from "./schedule/boardCoverage";
import {
  BoardContextMenu,
  type BoardMenuState,
} from "./schedule/BoardContextMenu";
import { useBoardKeys } from "./schedule/useBoardKeys";
import {
  type BoardLens,
  type useBoardPreferences,
} from "./schedule/useBoardPreferences";
import { boardCellKey, type BoardFocus } from "./schedule/boardFocus";
import { neighboringSchedules } from "./schedule/boardWeeks";
import { neighborRetry, useNeighborShifts } from "./schedule/useNeighborShifts";
import { useStableHandler } from "./schedule/useStableHandler";
import { TimeLegend, WeekGrid } from "./schedule/WeekGrid";
import {
  evaluateStaffCircadian,
  type StaffCircadianProfile,
} from "./lib/circadian";
import { BoardLensTelemetry } from "./schedule/SemanticZoomBar";
import { WeekStrip } from "./schedule/WeekStrip";
import { SearchIcon } from "./components/icons";
import { useBoardNavigation } from "./schedule/useBoardNavigation";
import { useBoardInteractions } from "./schedule/useBoardInteractions";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { listPositions } from "./lib/positionsCoverage";
import { useBoardRows } from "./schedule/useBoardRows";
import { useAvailabilityOverlay } from "./schedule/useAvailabilityOverlay";
import { LoadingLine } from "./components/LoadingLine";
import { Confirmation, LoadError } from "./RecordControls";
import { announce, useAnnouncement } from "./lib/announce";
import { calendarHref } from "./lib/availabilityPto";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import {
  type AssignmentIndex,
  assignmentsInRange,
  batchEditApplies,
  employeeLabel,
  isOpen,
  positionDescriptionWithSlot,
  positionTitleWithSlot,
  positionWithSlot,
  shiftsByPerson,
} from "./lib/board";
import type { Employee } from "./lib/employees";
import type { Assignment, Schedule } from "./lib/schedules";
import type { Candidates } from "./lib/scheduleEditor";
import type { BatchEditResult } from "./schedule/useAssignmentEdits";
import { useOverlayClearance } from "./schedule/useOverlayClearance";
import {
  computeFatigueHighlights,
  computeStaffWindowMetrics,
  totalPaidMinutes,
  type SchedulingPolicy,
} from "./lib/schedulingPolicy";
import { dayTitle } from "./lib/handoffWeeks";
import type { TimeOfDay } from "./lib/employees";
import { parseLocalDate, windowDate } from "./lib/localDate";
import { formatHours } from "./lib/duration";
import { firstEscape, isTypingTarget } from "./lib/dialogFocus";

const DayHandoffView = lazy(() =>
  import("./schedule/DayHandoffView").then((m) => ({
    default: m.DayHandoffView,
  })),
);
const FairnessView = lazy(() =>
  import("./schedule/FairnessView").then((m) => ({ default: m.FairnessView })),
);

const batchActions = [
  ["lock", "Lock"],
  ["unlock", "Unlock"],
  ["open", "Mark open"],
] as const;

export interface ReassignmentPreview {
  readonly assignment: Assignment;
  readonly targetEmployeeId: string;
  readonly targetDisplayName: string;
  readonly targetWeeklyMinutesBefore: number;
  readonly targetWeeklyMinutesAfter: number;
  readonly targetStatus: "eligible" | "requires_confirmation";
  readonly sourceEmployeeId: string | null;
}

/**
 * The bar over the bottom of the board. It owns the row under a dragged shift,
 * so moving across rows updates only this bar and not the whole board.
 */
function BoardDock({
  ref,
  summarize,
  children,
}: {
  ref: Ref<React.Dispatch<React.SetStateAction<string | null>>>;
  /** Text for a drop on this row. Null when nothing can be dropped on a row. */
  summarize: ((rowKey: string) => string | null) | null;
  children: ReactNode;
}) {
  const [rowKey, setRowKey] = useState<string | null>(null);
  useImperativeHandle(ref, () => setRowKey, []);
  if (!summarize && rowKey !== null) setRowKey(null);
  const summary = summarize && rowKey !== null ? summarize(rowKey) : null;
  if (!summary && !children) return null;
  return (
    <div className="board-floating-dock-anchor">
      {summary ? (
        <div className="board-floating-dock">
          <span className="board-floating-dock-label">{summary}</span>
        </div>
      ) : (
        children
      )}
    </div>
  );
}

/**
 * Unified schedule staffing board: 1W / 2W / 4W / 6W horizons aligned to
 * workweek & pay period anchor, optional Focus+Context table lens, Floating
 * Lens Dock, Staff / Position / Handoff / Fairness views, Y-axis hours/OT
 * meters, pinned daily coverage footer, and direct Drag-to-Reassign / Swap.
 */
export function ScheduleBoard({
  preferences,
  schedules = [],
  schedule,
  candidateRefresh,
  onReloadNeighbors,
  reviewedCandidates,
  roster,
  totalOtMinutes,
  besideFailed = false,
  policy,
  selectedId = "",
  staffLink,
  focusRequest = 0,
  focusShift,
  focus = null,
  onOpenGap,
  reassignmentPreview,
  onJumpToNextIssue,
  issueDetails,
  coverageNotice,
  onSelect,
  onQuickAssign,
  onQuickOpen,
  onQuickLockToggle,
  onBatchEdit,
  onSwapShifts,
  onCallOff,
  onAddShiftAt,
  onRemoveShift,
  onOpenHours,
  onOpenAnalytics,
  onOpenTypeIt,
  stagedCount = 0,
  stamping = false,
  onToggleStamps,
  readOnly = true,
  disabled = false,
  label,
}: {
  preferences: ReturnType<typeof useBoardPreferences>;
  schedules?: readonly Schedule[];
  schedule: Schedule;
  candidateRefresh: number | null;
  onReloadNeighbors: (() => void) | null;
  reviewedCandidates: () => Candidates | null;
  roster: AssignmentIndex;
  totalOtMinutes: number;
  /** The page already says that the neighboring schedules cannot be read. */
  besideFailed?: boolean;
  policy: SchedulingPolicy;
  selectedId?: string;
  staffLink: { employeeId: string; date: string } | null;
  focusRequest?: number;
  reassignmentPreview?: ReassignmentPreview | null;
  focusShift?: Assignment | undefined;
  /** What a tool outside the board draws on it. */
  focus?: BoardFocus | null | undefined;
  /** A short day or time of day in the bottom row was chosen. */
  onOpenGap?: ((date: string, period: TimeOfDay) => void) | undefined;
  onJumpToNextIssue?: (kind: "error" | "warning" | "open" | "any") => void;
  /** Detailed validation messages by assignment ID for hover previews. */
  issueDetails?: ReadonlyMap<string, AssignmentIssue> | undefined;
  coverageNotice?: string | undefined;
  onSelect?: (assignment: Assignment, employeeId?: string) => void;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
  onQuickOpen?: ((assignment: Assignment) => void) | undefined;
  onQuickLockToggle?: ((assignment: Assignment) => void) | undefined;
  onBatchEdit?:
    | ((
        targets: readonly Assignment[],
        kind: "lock" | "unlock" | "open",
        onComplete?: (result: BatchEditResult) => boolean,
      ) => void)
    | undefined;
  onSwapShifts?: ((first: Assignment, second: Assignment) => void) | undefined;
  onCallOff?: ((employeeId: string, shiftId?: string) => void) | undefined;
  onAddShiftAt?: ((date: string, employeeId: string) => void) | undefined;
  onRemoveShift?: ((assignment: Assignment) => void) | undefined;
  onOpenHours?: (() => void) | undefined;
  onOpenAnalytics: () => void;
  onOpenTypeIt?: (() => void) | undefined;
  stagedCount?: number;
  stamping?: boolean | undefined;
  /** Starts and ends the stamps mode. Undefined where it cannot be used. */
  onToggleStamps?: (() => void) | undefined;
  readOnly?: boolean | undefined;
  disabled?: boolean;
  label: string;
}) {
  const navigate = useNavigate();
  const { start_date: startDate, end_date: endDate } = schedule;
  const { rows: assignments, employeesById } = roster;
  const boardRef = useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = useState<BoardMenuState | null>(null);
  const [multiSelectedIds, setMultiSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const lastMultiAnchorRef = useRef<string | null>(null);
  const selectionVersionRef = useRef(0);
  const scheduleIdRef = useRef(schedule.id);
  const [pendingBatchOpen, setPendingBatchOpen] = useState<
    readonly Assignment[] | null
  >(null);
  const [selectionScheduleId, setSelectionScheduleId] = useState(schedule.id);
  if (selectionScheduleId !== schedule.id) {
    setSelectionScheduleId(schedule.id);
    if (multiSelectedIds.size > 0) setMultiSelectedIds(new Set());
    if (pendingBatchOpen !== null) setPendingBatchOpen(null);
  }
  useLayoutEffect(() => {
    if (scheduleIdRef.current !== schedule.id) {
      scheduleIdRef.current = schedule.id;
      lastMultiAnchorRef.current = null;
      selectionVersionRef.current += 1;
    }
  }, [schedule.id]);
  /** The person whose name was clicked. Everyone else is dimmed. */
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [openCollapsedPref, setOpenCollapsedPref] = useState<boolean | null>(
    null,
  );

  const {
    view,
    setView,
    horizon,
    boardLens,
    fatigueLens,
    focusContext,
    showLegend,
    density,
    weeks,
    setWeeks,
    quickFilter,
    setQuickFilter,
    hideEmpty,
    setHideEmpty,
  } = preferences;
  const effectiveLens: BoardLens =
    view === "employees"
      ? boardLens
      : boardLens === "coverage"
        ? "coverage"
        : "shifts";
  const modalToolActive =
    focus?.source === "gap" ||
    focus?.source === "stamps" ||
    focus?.source === "type-it";
  const gridView = view === "employees" || view === "positions";
  const canMove = gridView && !readOnly && !stamping && !modalToolActive;
  const swap = canMove ? onSwapShifts : undefined;

  const wrapRef = useRef<HTMLDivElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const dockRow =
    useRef<React.Dispatch<React.SetStateAction<string | null>>>(null);
  const disabledRef = useRef(disabled);
  useLayoutEffect(() => {
    disabledRef.current = disabled;
  });

  const effectiveMultiSelected = useMemo(() => {
    if (readOnly || !multiSelectedIds.size) return [] as Assignment[];
    const list: Assignment[] = [];
    for (const id of multiSelectedIds) {
      const a = roster.get(id);
      if (a) list.push(a);
    }
    return list;
  }, [readOnly, multiSelectedIds, roster]);

  const effectiveMultiSelectedMinutes = useMemo(
    () => totalPaidMinutes(effectiveMultiSelected),
    [effectiveMultiSelected],
  );

  const clearSelection = useCallback((announceClear = false) => {
    selectionVersionRef.current += 1;
    setMultiSelectedIds((prev) => (prev.size > 0 ? new Set() : prev));
    lastMultiAnchorRef.current = null;
    if (announceClear) announce("Selection cleared.");
  }, []);

  const readRenderedAssignmentOrder = useCallback((): string[] => {
    const root = wrapRef.current;
    if (!root) return [];
    const ids: string[] = [];
    const seen = new Set<string>();
    const buttons = root.querySelectorAll<HTMLButtonElement>(
      'tbody button.sb-card[data-assignment-id]:not(.is-elsewhere):not([aria-disabled="true"]):not(:disabled)',
    );
    for (const btn of buttons) {
      const id = btn.dataset.assignmentId;
      if (id && !seen.has(id) && roster.get(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    return ids;
  }, [roster]);

  const toggleMultiSelected = useStableHandler(
    (shift: Assignment, range = false) => {
      if (disabledRef.current) return;
      const prev = new Set(effectiveMultiSelected.map((a) => a.id));
      const next = new Set(prev);
      const anchor = lastMultiAnchorRef.current;
      let nextAnchor: string | null;
      if (range && anchor && prev.has(anchor)) {
        const order = readRenderedAssignmentOrder();
        const a = order.indexOf(anchor);
        const b = order.indexOf(shift.id);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          for (let i = lo; i <= hi; i++) next.add(order[i]!);
          nextAnchor = shift.id;
        } else {
          if (next.has(shift.id)) next.delete(shift.id);
          else next.add(shift.id);
          nextAnchor = next.has(shift.id) ? shift.id : null;
        }
      } else {
        if (next.has(shift.id)) next.delete(shift.id);
        else next.add(shift.id);
        nextAnchor = next.has(shift.id) ? shift.id : null;
      }
      selectionVersionRef.current += 1;
      lastMultiAnchorRef.current = nextAnchor;
      setMultiSelectedIds(next);
      announce(
        next.size === 0
          ? "Selection cleared."
          : `${next.size} ${next.size === 1 ? "shift" : "shifts"} selected.`,
      );
    },
  );

  const {
    draggingShift,
    dragCandidates,
    keyboardSwapSource,
    startSwap,
    cancelButton,
    cancelSwap,
    handleCardClick,
    handleCardKeyDown,
    startCardDrag,
    endCardDrag,
    dragOverTarget,
    leaveTarget,
    dropOnCard,
  } = useBoardInteractions({
    boardRef,
    roster,
    view,
    schedule,
    candidateRefresh,
    reviewedCandidates,
    readOnly,
    canMove,
    disabledRef,
    onSelect,
    onMultiToggle: !readOnly && onBatchEdit ? toggleMultiSelected : undefined,
    onQuickOpen,
    onQuickLockToggle,
    onSwapShifts: swap,
  });

  const showPositions = view === "positions" || view === "handoff";
  // The rank comes from Setup. Editing shifts does not change that order.
  const positions = useCommandQuery(showPositions ? "positions" : null, () =>
    listPositions(),
  );
  useOtherScreenChanges(positions.reload);
  const positionRank = useMemo(() => {
    const order = new Map(
      positions.data?.map((position, i) => [position.id, i]),
    );
    return (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  }, [positions.data]);

  const previewAnchor =
    view === "employees"
      ? reassignmentPreview?.assignment.schedule_date
      : undefined;
  const neighbors = useMemo(
    () => neighboringSchedules(schedules, schedule),
    [schedules, schedule],
  );
  const navigation = useBoardNavigation({
    assignments,
    startDate,
    endDate,
    view,
    horizon,
    effectiveWorkweekStart: policy.workweekStart,
    twoWeekAnchorDate: policy.twoWeekAnchorDate,
    selectedId,
    focusRequest,
    focusShift,
    previewAnchor:
      previewAnchor ??
      (focus?.source === "type-it" ||
      focus?.source === "gap" ||
      (focus?.source === "assign" && focus.moves)
        ? focus.date
        : undefined),
    previewKey:
      reassignmentPreview?.assignment.id ??
      (focus?.source === "assign" && focus.moves
        ? [...focus.moves.keys()].join(",")
        : undefined),
    stripWeeks: weeks,
    neighbors,
  });

  const {
    today,
    todayInRange,
    range,
    shownPage,
    movePage,
    anchor,
    setAnchor,
    dayOpen,
    setDayOpen,
    days,
    firstVisible,
    lastVisible,
    handoffAssignments,
    strip,
    showWeek,
  } = navigation;

  useOverlayClearance(boardRef, view, dayOpen);

  const recovery = useMemo(() => {
    if (!fatigueLens || view !== "employees" || !firstVisible || !lastVisible)
      return null;
    const scoreStart = windowDate(lastVisible, -13);
    // Keep labels on visible shifts. Include up to 48 hours of preceding
    // rest, overnight carry-in and starts on the next operational date.
    const first = firstVisible < scoreStart ? firstVisible : scoreStart;
    return {
      first: windowDate(first, -4),
      last: windowDate(lastVisible, 1),
      scoreStart,
      through: lastVisible,
    };
  }, [fatigueLens, view, firstVisible, lastVisible]);
  // The hour-by-hour count needs overnight conflicts even when neither
  // neighboring week is displayed. On duty reads its own previous final.
  const handoffRange = useMemo(
    () =>
      view === "handoff" && dayOpen
        ? { first: windowDate(anchor, -1), last: windowDate(anchor, 1) }
        : null,
    [view, dayOpen, anchor],
  );
  const nearby = useNeighborShifts(
    strip?.weeks,
    neighbors,
    roster,
    candidateRefresh === null ? null : besideFailed,
    recovery ?? handoffRange,
    view === "fairness" ? policy.workweekStart : undefined,
  );

  const visibleDateStrings = useMemo(
    () => days.filter((d) => d.inRange).map((d) => d.date),
    [days],
  );
  const manyOpenOnADay = useMemo(() => {
    const visibleSet = new Set(visibleDateStrings);
    const counts = new Map<string, number>();
    for (const a of roster.openRows) {
      if (!visibleSet.has(a.schedule_date)) continue;
      const next = (counts.get(a.schedule_date) ?? 0) + 1;
      if (next > 2) return true;
      counts.set(a.schedule_date, next);
    }
    return false;
  }, [roster.openRows, visibleDateStrings]);
  const collapseOpen = openCollapsedPref ?? manyOpenOnADay;
  const toggleOpenCollapsed = useCallback(
    () => setOpenCollapsedPref((v) => !(v ?? manyOpenOnADay)),
    [manyOpenOnADay],
  );
  const overlayDates = useMemo(
    () => days.filter((d) => d.inRange || d.side !== null).map((d) => d.date),
    [days],
  );
  const overlay = useAvailabilityOverlay(view === "employees", overlayDates);
  const { ghostMap } = overlay;

  const preview =
    view === "employees" &&
    previewAnchor &&
    visibleDateStrings.includes(previewAnchor)
      ? reassignmentPreview
      : null;
  const sourceKey = preview ? (preview.sourceEmployeeId ?? "open") : null;
  const targetKey = preview?.targetEmployeeId;
  const previewDate = preview?.assignment.schedule_date;

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)")
      .matches
      ? "instant"
      : "smooth";
    if (!preview) {
      if (selectedId)
        wrap
          .querySelector<HTMLElement>('button.sb-card[aria-pressed="true"]')
          ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior });
      return;
    }
    const ghost = wrap.querySelector<HTMLElement>(".sb-card.is-preview");
    if (!ghost) return;
    ghost.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior,
    });
  }, [preview, horizon, selectedId, focusRequest, view]);

  const answered =
    focus?.source === "gap" && focus.marks
      ? `${focus.date} ${focus.period}`
      : null;
  useEffect(() => {
    if (answered)
      wrapRef.current
        ?.querySelector(".sb-mark")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [answered, horizon]);

  const staffMetrics = useMemo(
    () =>
      view !== "employees"
        ? null
        : computeStaffWindowMetrics(
            (first, last) => assignmentsInRange(assignments, first, last),
            visibleDateStrings,
            employeesById,
            policy,
          ),
    [view, assignments, visibleDateStrings, employeesById, policy],
  );

  const fatigueHighlights = useMemo(
    () =>
      fatigueLens && view === "employees"
        ? computeFatigueHighlights(roster, policy)
        : null,
    [fatigueLens, view, roster, policy],
  );

  const circadianProfiles = useMemo<ReadonlyMap<
    string,
    StaffCircadianProfile
  > | null>(() => {
    if (!recovery || !nearby.ready) return null;
    const { first, last, scoreStart, through } = recovery;
    const adjacent = shiftsByPerson(
      assignmentsInRange(nearby.payRows, first, last),
    );
    const map = new Map<string, StaffCircadianProfile>();
    for (const id of employeesById.keys()) {
      const own = assignmentsInRange(
        roster.byPerson.get(id) ?? [],
        first,
        last,
      );
      const near = adjacent.get(id) ?? [];
      map.set(
        id,
        evaluateStaffCircadian(
          [...own, ...near],
          policy.minimumRestMinutes,
          scoreStart,
          through,
        ),
      );
    }
    return map;
  }, [
    recovery,
    nearby.ready,
    nearby.payRows,
    employeesById,
    roster,
    policy.minimumRestMinutes,
  ]);

  const coverageDates = useMemo(
    () =>
      strip
        ? strip.weeks
            .flatMap((week) => week.dates)
            .filter((date) => date >= startDate && date <= endDate)
        : gridView
          ? visibleDateStrings
          : [],
    [strip, startDate, endDate, gridView, visibleDateStrings],
  );
  const ownCoverage = useMemo(
    () => boardCoverage(assignments, coverageDates, issueDetails),
    [assignments, coverageDates, issueDetails],
  );
  const dailyCoverage = useMemo(() => {
    if (!strip || !nearby.assignments.length) return ownCoverage;
    const outside = strip.weeks
      .flatMap((week) => week.dates)
      .filter((date) => date < startDate || date > endDate);
    return new Map([
      ...boardCoverage(nearby.assignments, outside, undefined),
      ...ownCoverage,
    ]);
  }, [strip, nearby.assignments, ownCoverage, startDate, endDate]);

  const selectCard = useCallback(
    (shift: Assignment) => {
      if (disabledRef.current) return;
      clearSelection();
      handleCardClick(shift);
    },
    [clearSelection, handleCardClick],
  );
  const openShiftMenu = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, target: Assignment) => {
      e.preventDefault();
      if (disabledRef.current) return;
      setContextMenu({
        kind: "shift",
        x: e.clientX,
        y: e.clientY,
        assignment: target,
      });
    },
    [],
  );

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.shiftKey ||
        document.querySelector("dialog[open], :popover-open") ||
        (event.target instanceof Element &&
          event.target.closest(".ws-tool-bar"))
      )
        return;
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key === "/" &&
        view !== "handoff"
      ) {
        if (isTypingTarget(event.target)) return;
        event.preventDefault();
        filterInputRef.current?.focus();
        filterInputRef.current?.select();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view]);

  // Edge auto-scroll `.sb-wrap` when dragging shift cards or bench workers near its bounds.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !gridView || readOnly) return;
    let raf = 0;
    let dx = 0;
    let dy = 0;
    const step = () => {
      raf = 0;
      if (!dx && !dy) return;
      wrap.scrollBy(dx, dy);
      raf = requestAnimationFrame(step);
    };
    const onDragOver = (event: DragEvent) => {
      const types = event.dataTransfer?.types;
      if (
        !types ||
        (!types.includes("application/x-shifthappens-shift") &&
          !types.includes("application/x-shifthappens-bench-employee"))
      )
        return;
      const box = wrap.getBoundingClientRect();
      const edge = 44;
      dx =
        event.clientX < box.left + edge
          ? -12
          : event.clientX > box.right - edge
            ? 12
            : 0;
      dy =
        event.clientY < box.top + edge + 40
          ? -12
          : event.clientY > box.bottom - edge - 32
            ? 12
            : 0;
      if ((dx || dy) && !raf) raf = requestAnimationFrame(step);
    };
    const stop = () => {
      dx = 0;
      dy = 0;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    wrap.addEventListener("dragover", onDragOver);
    window.addEventListener("dragend", stop);
    window.addEventListener("drop", stop);
    return () => {
      stop();
      wrap.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragend", stop);
      window.removeEventListener("drop", stop);
    };
  }, [gridView, readOnly]);

  const metricsAfterMoves = useCallback(
    (
      moved: readonly {
        readonly assignment: Assignment;
        readonly to: string;
      }[],
      ids: ReadonlySet<string>,
    ) => {
      const movedIds = new Set(moved.map((move) => move.assignment.id));
      const affected = new Map<string, Employee>();
      for (const id of ids) {
        const employee = employeesById.get(id);
        if (employee) affected.set(employee.id, employee);
      }
      return computeStaffWindowMetrics(
        (first, last) => {
          const changes = [...ids]
            .flatMap((id) =>
              assignmentsInRange(roster.byPerson.get(id) ?? [], first, last),
            )
            .filter((a) => !movedIds.has(a.id));
          for (const { assignment, to } of moved)
            if (to !== "open")
              changes.push({
                ...assignment,
                open_shift: false,
                assigned_employee_id: to,
                assignment_source: "manual",
              });
          return changes;
        },
        visibleDateStrings,
        affected,
        policy,
      );
    },
    [roster, visibleDateStrings, employeesById, policy],
  );

  function dropSummary(shift: Assignment, rowKey: string) {
    if (rowKey === "open")
      return `Release to move ${positionWithSlot(shift)} to Open shifts`;
    const emp = employeesById.get(rowKey);
    const before = staffMetrics?.get(rowKey);
    const after = metricsAfterMoves(
      [{ assignment: shift, to: rowKey }],
      new Set([rowKey]),
    ).get(rowKey);
    if (!emp || !before || !after) return null;
    const addedMin = after.visiblePaidMinutes - before.visiblePaidMinutes;
    const addedOt =
      after.workweekOvertimeMinutes - before.workweekOvertimeMinutes;
    const status = dragCandidates?.get(rowKey);
    const note =
      addedOt > 0
        ? ` · adds ${formatHours(addedOt)} overtime`
        : status === "requires_confirmation"
          ? " · has a trade-off"
          : status === "eligible"
            ? " · ready"
            : "";
    return `${emp.display_name}: ${formatHours(before.visiblePaidMinutes)} → ${formatHours(after.visiblePaidMinutes)} (${addedMin > 0 ? "+" : ""}${formatHours(addedMin)})${note}`;
  }

  const moves = useMemo(() => {
    const list: { assignment: Assignment; to: string; caution: boolean }[] = [];
    if (preview)
      list.push({
        assignment: preview.assignment,
        to: preview.targetEmployeeId,
        caution: preview.targetStatus === "requires_confirmation",
      });
    if (view !== "employees") return list;
    for (const [id, holder] of focus?.moves ?? []) {
      const assignment = roster.get(id);
      const to = holder ?? "open";
      if (
        !assignment ||
        preview?.assignment.id === id ||
        (holder !== null && !roster.employeeNames.has(holder)) ||
        to === (isOpen(assignment) ? "open" : assignment.assigned_employee_id)
      )
        continue;
      list.push({ assignment, to, caution: false });
    }
    return list;
  }, [preview, view, focus?.moves, roster]);

  const asksWho = focus?.source === "gap";
  const listsEveryone = asksWho || focus?.source === "stamps";
  const shownFilter = listsEveryone ? "all" : quickFilter;
  const hidesEmpty = hideEmpty && !listsEveryone;

  const typedRows = useMemo(() => {
    if (view !== "employees" || focus?.source !== "type-it") return null;
    const keys = new Set(focus.litEmployees);
    for (const { employeeId } of focus.timeOff ?? []) keys.add(employeeId);
    for (const { assignment, to } of moves) {
      keys.add(to);
      keys.add(
        (!isOpen(assignment) && assignment.assigned_employee_id) || "open",
      );
    }
    if (focus.marks) keys.add("open");
    return keys;
  }, [view, focus, moves]);

  const [foundId, setFoundId] = useState<string | null>(null);
  const keepRows = useMemo(
    () => (foundId ? new Set([foundId, ...(typedRows ?? [])]) : typedRows),
    [foundId, typedRows],
  );
  const movingToOpen = moves.some((move) => move.to === "open");
  const openCollapsed = collapseOpen && !movingToOpen;
  const boardRows = useBoardRows({
    view,
    positionRank,
    roster,
    neighbors: {
      assignments: nearby.assignments,
      first: days[0]?.date,
      last: days.at(-1)?.date,
    },
    firstVisible,
    lastVisible,
    selectedId,
    sourceKey,
    targetKey,
    issueDetails,
    showDropTargets: view === "employees" && draggingShift !== null,
    canOpen: Boolean(onQuickOpen),
    quickFilter: shownFilter,
    hideEmpty: hidesEmpty,
    keepOrder: true,
    keepOpenRow: movingToOpen,
    keepRows,
  });

  const { matchingStaff, filterText, exactStaffId, setFilter } = boardRows;
  const [shownLink, setShownLink] = useState<typeof staffLink>(null);
  if (staffLink && staffLink !== shownLink) {
    setShownLink(staffLink);
    const { employeeId, date } = staffLink;
    const displayName = roster.employeeNames.get(employeeId);
    if (displayName) {
      setPickedId(null);
      setFilter({ employeeId, displayName });
      // A run or pay period can start before this schedule.
      if (parseLocalDate(date).ok)
        setAnchor(
          date < startDate ? startDate : date > endDate ? endDate : date,
        );
    }
  }
  const filters = `${view}|${shownFilter}|${hidesEmpty}|${filterText}`;
  const [foundWith, setFoundWith] = useState(filters);
  if (filters !== foundWith) {
    setFoundWith(filters);
    setFoundId(null);
  }
  const [listedEveryone, setListedEveryone] = useState(listsEveryone);
  if (listsEveryone !== listedEveryone) {
    setListedEveryone(listsEveryone);
    if (listsEveryone) {
      setPickedId(null);
      setFilter("");
    }
  }
  const { rows, beside } = boardRows;
  const projected = useMemo(() => {
    if (!moves.length) return null;
    const ids = new Set<string>();
    for (const { assignment, to } of moves) {
      if (to !== "open") ids.add(to);
      if (assignment.assigned_employee_id && !isOpen(assignment))
        ids.add(assignment.assigned_employee_id);
    }
    return metricsAfterMoves(moves, ids);
  }, [moves, metricsAfterMoves]);

  const litEmployees = useMemo(() => {
    if (view !== "employees") return null;
    if (focus?.source === "stamps") return focus.litEmployees ?? null;
    const known = (ids: ReadonlySet<string> | undefined) =>
      ids && rows.some((row) => ids.has(row.key)) ? ids : null;
    return (
      (pickedId && known(new Set([pickedId]))) || known(focus?.litEmployees)
    );
  }, [view, rows, pickedId, focus]);

  const selecting = gridView && effectiveMultiSelected.length > 0;
  const picking =
    view === "employees" && rows.some((row) => row.key === pickedId);
  useEffect(() => {
    if (!selecting && !picking) return;
    function escape(event: KeyboardEvent) {
      if (
        !firstEscape(event) ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      event.preventDefault();
      if (selecting) clearSelection(true);
      else setPickedId(null);
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [selecting, picking, clearSelection]);

  const markedDate = previewDate ?? focus?.date;

  const order = useMemo(
    () => focus?.sections?.map((s) => s.employeeIds.join()).join("|") ?? "",
    [focus?.sections],
  );
  const effectiveBands = asksWho || effectiveLens === "coverage";
  const keyboard = useBoardKeys(
    wrapRef,
    rows,
    dailyCoverage,
    disabled,
    !!onSelect,
    shownPage,
    `${view}|${days[0]?.date ?? ""}|${days.length}|${effectiveBands}|${listsEveryone}|${focusContext}|${openCollapsed}|${order}`,
    movePage,
    focus?.marks,
    moves,
  );
  useAnnouncement(
    range ? null : "This schedule’s date range could not be read.",
    "assertive",
  );
  useAnnouncement(
    keyboardSwapSource
      ? `Swap with ${
          keyboardSwapSource.open_shift
            ? "open shift"
            : employeeLabel(keyboardSwapSource)
        } (${positionDescriptionWithSlot(keyboardSwapSource)} · ${dayTitle(
          keyboardSwapSource.schedule_date,
        )}). Choose the shift to swap with, or press Escape to cancel.`
      : null,
  );

  const first = days[0]?.date ?? "";
  const last = days.at(-1)?.date ?? "";
  const handoffShifts = useMemo(() => {
    if (view !== "handoff") return handoffAssignments;
    const near = assignmentsInRange(
      nearby.payRows,
      handoffRange && handoffRange.first < first ? handoffRange.first : first,
      handoffRange && handoffRange.last > last ? handoffRange.last : last,
    );
    return near.length
      ? [
          ...near.filter((a) => a.schedule_date < startDate),
          ...handoffAssignments,
          ...near.filter((a) => a.schedule_date >= startDate),
        ]
      : handoffAssignments;
  }, [
    view,
    nearby.payRows,
    first,
    last,
    startDate,
    handoffRange,
    handoffAssignments,
  ]);

  // Focused week index inside `days` when Focus+Context lens is active.
  const focusedWeekIdx = useMemo(() => {
    if (!focusContext || weeks <= 1) return -1;
    const idx = days.findIndex((d) => d.date === anchor);
    return idx >= 0 ? Math.floor(idx / 7) : 0;
  }, [focusContext, weeks, days, anchor]);

  function chooseEmptyDay(
    e: React.MouseEvent<HTMLElement>,
    row: { readonly key: string; readonly label: string },
    date: string,
  ) {
    if (disabledRef.current) return;
    const isContext = e.type === "contextmenu";
    const rect = isContext ? null : e.currentTarget.getBoundingClientRect();
    const ghost = ghostMap.get(boardCellKey(row.key, date));
    setContextMenu({
      kind: "empty",
      x: rect ? rect.left : e.clientX,
      y: rect ? rect.bottom + 4 : e.clientY,
      employeeId: row.key,
      employeeName: row.label,
      date,
      ghostKind: ghost?.kind,
      openOnDay: assignmentsInRange(roster.openRows, date, date).filter(
        (r) => !r.locked,
      ),
    });
  }
  function openStaffMenu(
    e: React.MouseEvent<HTMLElement>,
    employeeId: string,
    employeeName: string,
  ) {
    e.preventDefault();
    const box =
      e.type === "click" && e.detail === 0
        ? e.currentTarget.getBoundingClientRect()
        : null;
    setContextMenu({
      kind: "staff",
      x: box ? box.left : e.clientX,
      y: box ? box.bottom + 4 : e.clientY,
      employeeId,
      employeeName,
    });
  }
  function dragOverCell(e: React.DragEvent<HTMLElement>, rowKey: string) {
    dragOverTarget(e);
    dockRow.current?.(rowKey);
  }
  function leaveCell(e: React.DragEvent<HTMLElement>, rowKey: string) {
    const to = e.relatedTarget;
    if (
      to instanceof Element &&
      e.currentTarget.contains(to) &&
      !to.closest(".sb-card")
    )
      return;
    leaveTarget(e);
    dockRow.current?.((key) => (key === rowKey ? null : key));
  }
  function dropOnCell(e: React.DragEvent<HTMLElement>, rowKey: string) {
    e.preventDefault();
    dockRow.current?.(null);
    endCardDrag();
    if (disabledRef.current || !draggingShift) return;
    if (rowKey === "open") onQuickOpen?.(draggingShift);
    else onQuickAssign?.(draggingShift, rowKey);
  }
  function openFromSummary(shift: Assignment, employeeId?: string) {
    if (disabledRef.current) return;
    cancelSwap();
    onSelect?.(shift, employeeId);
  }
  function holdFoundRow(e: React.FocusEvent<HTMLElement>) {
    const key = e.target.dataset.boardKey;
    const id = key?.startsWith("name-") ? key.slice("name-".length) : null;
    if (id && typedRows?.has(id)) setFoundId(id);
  }
  function blockCardDrag(e: React.DragEvent<HTMLElement>) {
    if (!disabledRef.current) return;
    e.preventDefault();
    e.stopPropagation();
  }

  const nothingFound =
    rows.length === 0 ||
    (filterText.trim() !== "" && rows.every((row) => row.open));
  const emptyNotice =
    assignments.length === 0 ? (
      <p className="status-line">This schedule has no shifts.</p>
    ) : (
      nothingFound && (
        <div className="board-filter-empty">
          <p className="status-line">No rows match your current filter.</p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setFilter("");
              setQuickFilter("all");
              setHideEmpty(false);
              wrapRef.current?.focus({ preventScroll: true });
            }}
          >
            Reset filters
          </button>
        </div>
      )
    );

  const pickPerson = useStableHandler((id: string) =>
    setPickedId((picked) => (picked === id ? null : id)),
  );
  const onEmptyDay = useStableHandler(chooseEmptyDay);
  const onStaffMenu = useStableHandler(openStaffMenu);
  const onDragOverCell = useStableHandler(dragOverCell);
  const onLeaveCell = useStableHandler(leaveCell);
  const onDropOnCell = useStableHandler(dropOnCell);
  const selectHandoffShift = useStableHandler((shift: Assignment) => {
    if (disabledRef.current) return;
    setAnchor(shift.schedule_date);
    onSelect?.(shift);
  });
  const selectFairnessStaff = useStableHandler(
    (person: { readonly employeeId: string; readonly displayName: string }) => {
      const shifts = roster.byPerson.get(person.employeeId);
      if (
        shifts?.length &&
        !assignmentsInRange(shifts, firstVisible, lastVisible).length
      )
        setAnchor(shifts[0]!.schedule_date);
      setQuickFilter("all");
      setHideEmpty(false);
      setFilter(person);
      setView("employees");
      focusAfterRender(
        () =>
          wrapRef.current?.querySelector<HTMLButtonElement>(
            `button[data-board-key="name-${CSS.escape(person.employeeId)}"]`,
          ) ?? filterInputRef.current,
        true,
      );
    },
  );
  const actions = useMemo(
    () => ({
      pickPerson,
      chooseEmptyDay: onEmptyDay,
      openStaffMenu: onStaffMenu,
      dragOverCell: onDragOverCell,
      leaveCell: onLeaveCell,
      dropOnCell: onDropOnCell,
    }),
    [
      pickPerson,
      onEmptyDay,
      onStaffMenu,
      onDragOverCell,
      onLeaveCell,
      onDropOnCell,
    ],
  );

  const commitBatchAction = useCallback(
    (eligible: readonly Assignment[], kind: "lock" | "unlock" | "open") => {
      if (!onBatchEdit || !eligible.length) return;
      const startedVersion = selectionVersionRef.current;
      const startedScheduleId = scheduleIdRef.current;
      const eligibleIds = new Set(eligible.map((s) => s.id));
      onBatchEdit(eligible, kind, (outcome) => {
        if (
          scheduleIdRef.current !== startedScheduleId ||
          selectionVersionRef.current !== startedVersion
        )
          return false;
        if (outcome.status === "completed") {
          clearSelection();
          return true;
        }
        if (outcome.status === "partial") {
          const remaining = [...eligibleIds].filter(
            (id) => !outcome.committedIds.has(id),
          );
          selectionVersionRef.current += 1;
          setMultiSelectedIds(new Set(remaining));
          const currentAnchor = lastMultiAnchorRef.current;
          lastMultiAnchorRef.current =
            currentAnchor && remaining.includes(currentAnchor)
              ? currentAnchor
              : (remaining.at(-1) ?? null);
          return true;
        }
        return true;
      });
    },
    [onBatchEdit, clearSelection],
  );
  const runBatchAction = useCallback(
    (targets: readonly Assignment[], kind: "lock" | "unlock" | "open") => {
      if (!onBatchEdit) return;
      const eligible = targets.filter((s) => batchEditApplies(kind, s));
      if (!eligible.length) return;
      if (kind === "open" && eligible.length > 1) {
        setPendingBatchOpen(eligible);
        return;
      }
      commitBatchAction(eligible, kind);
    },
    [onBatchEdit, commitBatchAction],
  );

  if (!range)
    return (
      <p className="notice notice-error">
        This schedule&rsquo;s date range could not be read.
      </p>
    );

  const caption = `${label}, ${dayTitle(first)} to ${dayTitle(last)}, rows by ${view === "employees" ? "staff" : "position"}`;
  const canDrag = canMove && Boolean(onQuickAssign || swap);

  const dock = (
    <BoardDock
      ref={dockRow}
      summarize={
        draggingShift && view === "employees"
          ? (rowKey) => dropSummary(draggingShift, rowKey)
          : null
      }
    >
      {keyboardSwapSource ? (
        <div className="board-floating-dock is-swap">
          <span
            className="board-floating-dock-label"
            title={positionTitleWithSlot(keyboardSwapSource)}
          >
            ⇄ Swap with{" "}
            {keyboardSwapSource.open_shift
              ? "Open shift"
              : employeeLabel(keyboardSwapSource)}{" "}
            ({positionWithSlot(keyboardSwapSource)} ·{" "}
            {dayTitle(keyboardSwapSource.schedule_date)})
          </span>
          <span className="board-floating-dock-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn btn-sm"
            ref={cancelButton}
            onClick={cancelSwap}
          >
            Cancel swap (Esc)
          </button>
        </div>
      ) : (
        effectiveMultiSelected.length > 0 &&
        onBatchEdit && (
          <div
            className="board-floating-dock is-batch"
            role="region"
            aria-label="Batch shift actions"
          >
            <span className="board-batch-count">
              {effectiveMultiSelected.length} selected ·{" "}
              {formatHours(effectiveMultiSelectedMinutes)}
            </span>
            <span className="board-floating-dock-sep" aria-hidden="true" />
            {batchActions.map(([kind, text]) => {
              const eligible = effectiveMultiSelected.filter((s) =>
                batchEditApplies(kind, s),
              );
              if (!eligible.length) return null;
              return (
                <button
                  key={kind}
                  type="button"
                  className={
                    kind === "open" ? "btn btn-sm btn-danger" : "btn btn-sm"
                  }
                  disabled={disabled}
                  onClick={() => runBatchAction(effectiveMultiSelected, kind)}
                >
                  {text}
                </button>
              );
            })}
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={(event) => {
                clearSelection(true);
                if (event.detail === 0)
                  wrapRef.current
                    ?.querySelector<HTMLButtonElement>(
                      'button[data-board-key][tabindex="0"]',
                    )
                    ?.focus();
              }}
            >
              Clear
            </button>
          </div>
        )
      )}
    </BoardDock>
  );

  const pickedName =
    pickedId && rows.some((row) => row.key === pickedId)
      ? (roster.employeeNames.get(pickedId) ?? null)
      : null;

  const lensControls = gridView && !modalToolActive && (
    <BoardLensTelemetry
      totalOtMinutes={totalOtMinutes}
      disabled={disabled}
      preferences={preferences}
      effectiveLens={effectiveLens}
      todayInRange={todayInRange}
      pickedName={pickedName}
      onClearPicked={() => setPickedId(null)}
      stamping={stamping}
      onToggleStamps={onToggleStamps}
      onToday={() => {
        if (todayInRange) setAnchor(today);
      }}
      onOpenHours={() => onOpenHours?.()}
      onOpenTypeIt={onOpenTypeIt}
      stagedCount={stagedCount}
    />
  );

  return (
    <div
      ref={boardRef}
      className={`board${gridView ? " has-grid" : ""}`}
      onFocus={holdFoundRow}
    >
      {strip && !(view === "handoff" && dayOpen) ? (
        <WeekStrip
          weeks={strip.weeks}
          endDate={endDate}
          coverage={dailyCoverage}
          coverageChecked={!coverageNotice}
          neighbors={nearby}
          length={weeks}
          onLength={setWeeks}
          onWeek={(firstDay) => {
            if (focusContext && weeks > 1) {
              // In Focus+Context mode, clicking a week expands that week in place.
              setAnchor(firstDay);
            } else {
              if (weeks > 2) setWeeks(1);
              showWeek(firstDay);
            }
          }}
        >
          {lensControls}
        </WeekStrip>
      ) : (
        lensControls && <div className="week-bar sb-weeks">{lensControls}</div>
      )}

      {gridView && coverageNotice && (
        <p className="board-coverage-notice">{coverageNotice}</p>
      )}
      {strip && nearby.error && !besideFailed && (
        <LoadError
          message={`The weeks beside this schedule could not be loaded. ${nearby.error}`}
          {...neighborRetry(nearby, onReloadNeighbors)}
        />
      )}
      {showPositions && positions.error && (
        <LoadError
          message={`Position order could not be refreshed. ${positions.error}`}
          onRetry={positions.reload}
        />
      )}
      {overlay.error && (
        <LoadError
          message={`Availability and PTO could not be displayed. ${overlay.error}`}
          onRetry={overlay.reload}
        />
      )}

      {view === "handoff" ? (
        <Suspense fallback={<LoadingLine text="Loading schedule view…" />}>
          <DayHandoffView
            scheduleId={schedule.id}
            refresh={candidateRefresh}
            onReloadNeighbors={onReloadNeighbors}
            neighborWindows={roster.neighborWindows}
            positionRank={positionRank}
            dayOpen={dayOpen}
            onDayOpen={setDayOpen}
            startDate={startDate}
            endDate={endDate}
            today={today}
            todayInRange={todayInRange}
            schedules={schedules}
            date={anchor}
            days={days}
            assignments={handoffShifts}
            {...(days.length > 0
              ? {
                  weeks,
                  firstDate: days[0]!.date,
                  lastDate: days.at(-1)!.date,
                }
              : undefined)}
            issues={issueDetails}
            coverageNotice={
              coverageNotice ??
              (handoffRange && !nearby.ready
                ? "Coverage may change when the adjacent shifts load."
                : undefined)
            }
            selectedId={selectedId}
            focusRequest={focusRequest}
            onDate={setAnchor}
            onSelect={onSelect ? selectHandoffShift : undefined}
            onNext={
              onJumpToNextIssue &&
              ((issueDetails?.size ?? 0) > 0 || roster.openRows.length > 0)
                ? () => {
                    if (!disabledRef.current) onJumpToNextIssue("any");
                  }
                : undefined
            }
          />
        </Suspense>
      ) : view === "fairness" ? (
        <Suspense fallback={<LoadingLine text="Loading schedule view…" />}>
          <FairnessView
            onOpenAnalytics={onOpenAnalytics}
            roster={roster}
            neighborShifts={nearby.payRows}
            policy={policy}
            startDate={startDate}
            endDate={endDate}
            weeks={weeks}
            firstDate={days[0]?.date}
            lastDate={days.at(-1)?.date}
            filterText={filterText}
            onFilterChange={setFilter}
            filterInputRef={filterInputRef}
            matchingStaff={matchingStaff}
            exactStaffId={exactStaffId}
            onSelectStaff={selectFairnessStaff}
            onSelectShift={onSelect ? selectHandoffShift : undefined}
          />
        </Suspense>
      ) : (
        <>
          <WeekGrid
            wrapRef={wrapRef}
            keyboard={keyboard}
            label={label}
            caption={caption}
            corner={
              <label className="sb-find">
                <SearchIcon />
                <input
                  ref={filterInputRef}
                  type="search"
                  value={filterText}
                  placeholder={
                    view === "employees" ? "Find staff" : "Find position"
                  }
                  aria-label={
                    view === "employees" ? "Find staff" : "Find position"
                  }
                  onChange={(e) => setFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (!firstEscape(e.nativeEvent) || !filterText) return;
                    e.preventDefault();
                    setFilter("");
                  }}
                />
              </label>
            }
            busy={disabled}
            compact={density === "compact"}
            days={days}
            weeks={weeks}
            totalColumns={effectiveLens === "hours"}
            boardLens={effectiveLens}
            openCollapsed={openCollapsed}
            onToggleOpenCollapsed={
              movingToOpen ? undefined : toggleOpenCollapsed
            }
            focusedWeekIdx={focusedWeekIdx}
            onFocusWeek={(date) => setAnchor(date)}
            assignments={assignments}
            adjacent={nearby.assignments}
            view={view}
            today={today}
            rows={rows}
            beside={beside}
            outsideText={nearby.outsideText}
            besideSchedules={nearby.schedules}
            coverage={dailyCoverage}
            employeesById={employeesById}
            metrics={staffMetrics}
            projected={projected}
            issues={issueDetails}
            fatigue={fatigueHighlights}
            circadian={circadianProfiles}
            ghosts={ghostMap}
            showAvailable={effectiveLens === "preferences"}
            focus={focus}
            moves={moves}
            markedDate={markedDate}
            bands={effectiveBands}
            pickedId={pickedId}
            litEmployees={litEmployees}
            selectedId={selectedId}
            multiSelectedIds={multiSelectedIds}
            dragging={draggingShift}
            dropStatuses={dragCandidates}
            swapSourceId={keyboardSwapSource?.id}
            canDrag={canDrag}
            canAssign={Boolean(onQuickAssign)}
            canOpen={Boolean(onQuickOpen)}
            canEditDays={!readOnly && view === "employees"}
            stamping={stamping}
            onToggleStamps={onToggleStamps}
            onDropBenchEmployee={
              canMove && !disabled ? onQuickAssign : undefined
            }
            cards={{
              onSelect: onSelect ? selectCard : undefined,
              onMultiToggle:
                !readOnly && onBatchEdit ? toggleMultiSelected : undefined,
              onContextMenu: openShiftMenu,
              onDragStart: startCardDrag,
              onDragEnd: endCardDrag,
              onDropOnCard:
                canDrag && draggingShift && swap ? dropOnCard : undefined,
              onKeyDown: handleCardKeyDown,
            }}
            actions={actions}
            onOpenGap={view === "employees" ? onOpenGap : undefined}
            onOpenShift={onSelect ? openFromSummary : undefined}
            onDragStartCapture={blockCardDrag}
          />
          {dock}
          {showLegend && assignments.length > 0 && (
            <TimeLegend
              staff={view === "employees"}
              showAvailable={effectiveLens === "preferences"}
            />
          )}
          {emptyNotice}
        </>
      )}

      {contextMenu && (
        <BoardContextMenu
          candidateRefresh={candidateRefresh}
          reviewedCandidates={reviewedCandidates}
          menu={contextMenu}
          coverage={ownCoverage}
          schedule={schedule}
          roster={roster}
          policy={policy}
          readOnly={readOnly}
          disabled={disabled}
          selectedShifts={effectiveMultiSelected}
          onBatchEdit={!readOnly && onBatchEdit ? runBatchAction : undefined}
          onClearSelection={() => clearSelection(true)}
          onToggleMultiSelect={
            !readOnly && onBatchEdit
              ? (shift) => toggleMultiSelected(shift, false)
              : undefined
          }
          onClose={() => setContextMenu(null)}
          onInspect={openFromSummary}
          onStartSwap={swap ? startSwap : undefined}
          onQuickOpen={onQuickOpen}
          onQuickLockToggle={onQuickLockToggle}
          onQuickAssign={onQuickAssign}
          onCallOff={onCallOff}
          onAddShift={onAddShiftAt}
          onRemoveShift={onRemoveShift}
          onFocusStaff={(employeeId, displayName) => {
            setView("employees");
            setFilter({ employeeId, displayName });
          }}
          onOpenPto={(employeeId, date) => {
            void navigate(
              calendarHref({
                employee_id: employeeId,
                start_date: date,
                end_date: date,
              }),
            );
          }}
          onOpenPerson={(employeeId) => {
            void navigate(
              `/employees?employee=${encodeURIComponent(employeeId)}`,
            );
          }}
        />
      )}
      {pendingBatchOpen && onBatchEdit && (
        <Confirmation
          title={`Mark ${pendingBatchOpen.length} shifts open?`}
          tone="warning"
          danger
          busy={disabled}
          confirmLabel={`Mark ${pendingBatchOpen.length} open`}
          busyLabel="Opening…"
          onCancel={() => setPendingBatchOpen(null)}
          onConfirm={() => {
            const targets = pendingBatchOpen;
            setPendingBatchOpen(null);
            commitBatchAction(targets, "open");
          }}
        >
          <div className="stack">
            {(() => {
              const staffCount = new Set(
                pendingBatchOpen
                  .map((s) => s.assigned_employee_id)
                  .filter(Boolean),
              ).size;
              return (
                <p>
                  This will unassign{" "}
                  <strong>
                    {pendingBatchOpen.length} shifts across {staffCount}{" "}
                    {staffCount === 1 ? "person" : "staff"}
                  </strong>{" "}
                  ({formatHours(totalPaidMinutes(pendingBatchOpen))}).
                </p>
              );
            })()}
            {pendingBatchOpen.length > 20 && (
              <p className="notice notice-warn">
                This batch has more than 20 shifts and may exceed single-step
                Undo history.
              </p>
            )}
          </div>
        </Confirmation>
      )}
    </div>
  );
}
