import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { Link } from "react-router";
import { CloseIcon, SearchIcon } from "../components/icons";
import { useAnnouncement } from "../lib/announce";
import {
  assignmentsInRange,
  boardShiftClock,
  dateSpanLabel,
  isOpen,
  positionTitleWithSlot,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import {
  noFreeCandidates,
  rankCandidates,
  whyNot,
} from "../lib/candidateRanking";
import { firstEscape } from "../lib/dialogFocus";
import { openReasons, type GenerationWarning } from "../lib/generation";
import { dayTitle } from "../lib/handoffWeeks";
import type { PeriodWeeks } from "../lib/periods";
import { peopleCount, plural } from "../lib/text";
import { useAssignmentCandidates } from "../schedule/useAssignmentCandidates";
import { scheduleHref, type Assignment, type Schedule } from "../lib/schedules";
import {
  computeStaffWindowMetrics,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { LoadError } from "../RecordControls";
import { boardCoverage } from "../schedule/boardCoverage";
import type { BoardFocus } from "../schedule/boardFocus";
import {
  boardWeeks,
  neighboringSchedules,
  turnedPage,
} from "../schedule/boardWeeks";
import { useAvailabilityOverlay } from "../schedule/useAvailabilityOverlay";
import { useBoardKeys } from "../schedule/useBoardKeys";
import { useBoardRows } from "../schedule/useBoardRows";
import {
  neighborRetry,
  useNeighborShifts,
} from "../schedule/useNeighborShifts";
import { useStableHandler } from "../schedule/useStableHandler";
import { TimeLegend, WeekGrid, type BoardActions } from "../schedule/WeekGrid";
import { WeekStrip } from "../schedule/WeekStrip";
import { KEEP_DRAFT } from "./unkeptDraftList";

const noMoves: ComponentProps<typeof WeekGrid>["moves"] = [];
const noIds: ReadonlySet<string> = new Set();
const nothing = () => undefined;

/** Compact read-only open-shift popover anchored to the clicked shift so .draft-side stays steady. */
export function DraftOpenInspector({
  schedule,
  roster,
  shift,
  warnings,
  policy,
  busy,
  canEdit = true,
  reloadDisabled = busy,
  candidateRefresh,
  fresh,
  onReload,
  onToggle,
  onClose,
}: {
  schedule: Schedule;
  roster: AssignmentIndex;
  shift: Assignment;
  warnings: readonly GenerationWarning[] | undefined;
  policy: SchedulingPolicy;
  busy: boolean;
  canEdit?: boolean;
  reloadDisabled?: boolean;
  candidateRefresh: number | null;
  fresh: boolean;
  onReload: () => void;
  onToggle: (shift: Assignment) => void;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, [shift.id]);

  useLayoutEffect(() => {
    const anchorSelector = `.draft-board .sb-card[data-assignment-id="${CSS.escape(shift.id)}"]`;
    const findAnchor = () =>
      document.querySelector<HTMLElement>(anchorSelector);
    const place = () => {
      const panel = panelRef.current;
      if (!panel) return;
      const anchor = findAnchor();
      const box = panel.getBoundingClientRect();
      const pad = 12;
      let nextLeft: number;
      let nextTop: number;
      if (!anchor) {
        nextLeft = Math.max(pad, window.innerWidth - box.width - pad);
        nextTop = Math.max(pad, 96);
      } else {
        const rect = anchor.getBoundingClientRect();
        const rightSpace = window.innerWidth - rect.right - pad;
        nextLeft =
          rightSpace >= box.width + 8
            ? rect.right + 8
            : rect.left - box.width - 8 >= pad
              ? rect.left - box.width - 8
              : Math.max(
                  pad,
                  Math.min(
                    rect.left + rect.width / 2 - box.width / 2,
                    window.innerWidth - box.width - pad,
                  ),
                );
        nextTop = Math.max(
          pad,
          Math.min(rect.top, window.innerHeight - box.height - pad),
        );
      }
      const left = Math.round(nextLeft);
      const top = Math.round(nextTop);
      setPos((cur) =>
        cur && cur.left === left && cur.top === top ? cur : { left, top },
      );
    };
    place();
    const anchor = findAnchor();
    const scrollEl = document.querySelector<HTMLElement>(
      ".draft-board .sb-wrap",
    );
    const cellEl = anchor?.closest<HTMLElement>(".sb-cell") ?? null;
    const mainEl =
      anchor?.closest<HTMLElement>(".main-content") ??
      document.querySelector<HTMLElement>(".main-content");
    const scrollers = [cellEl, mainEl].filter(
      (el, i, arr): el is HTMLElement => el !== null && arr.indexOf(el) === i,
    );
    window.addEventListener("resize", place);
    scrollEl?.addEventListener("scroll", place, {
      passive: true,
      capture: true,
    });
    for (const el of scrollers) {
      el.addEventListener("scroll", place, { passive: true });
    }
    const ro = new ResizeObserver(place);
    if (panelRef.current) ro.observe(panelRef.current);
    if (scrollEl) ro.observe(scrollEl);
    if (anchor) ro.observe(anchor);
    return () => {
      window.removeEventListener("resize", place);
      scrollEl?.removeEventListener("scroll", place, true);
      for (const el of scrollers) {
        el.removeEventListener("scroll", place);
      }
      ro.disconnect();
    };
  }, [shift.id]);

  const dismiss = useCallback(() => {
    const shiftId = shift.id;
    onClose();
    requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(
        `.draft-board .sb-card[data-assignment-id="${CSS.escape(shiftId)}"]`,
      );
      if (card?.isConnected) {
        card.focus({ preventScroll: true });
        return;
      }
      const fallback =
        document.querySelector<HTMLElement>(
          '.draft-board .sb-wrap [tabindex="0"]',
        ) ?? document.querySelector<HTMLElement>(".draft-board .sb-wrap");
      fallback?.focus({ preventScroll: true });
    });
  }, [onClose, shift.id]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!firstEscape(event)) return;
      if (document.querySelector("dialog[open], :popover-open")) return;
      event.preventDefault();
      dismiss();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (document.querySelector("dialog[open]")) return;
      const targetEl = event.target;
      if (!(targetEl instanceof Node)) return;
      if (
        panelRef.current?.contains(targetEl) ||
        (targetEl instanceof Element &&
          targetEl.closest(".draft-board .sb-card"))
      )
        return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [dismiss, onClose]);

  const autoReasons = useMemo(
    () =>
      openReasons(shift, warnings).map(
        ({ label, count }) => `${label} (${peopleCount(count)})`,
      ),
    [shift, warnings],
  );
  const openCheck = useAssignmentCandidates(schedule, shift, candidateRefresh);
  const openExplainer = useMemo(() => {
    if (!openCheck.data) return null;
    const ranked = rankCandidates(
      openCheck.data.candidates,
      shift,
      roster,
      policy,
    );
    let readyCount = 0;
    let cautionCount = 0;
    const reasonTotals = new Map<string, number>();
    for (const c of ranked) {
      if (c.tone === "ready") {
        readyCount++;
        continue;
      }
      if (c.tone === "caution") cautionCount++;
      const reason = c.reasons[0]?.tag ?? whyNot(c);
      reasonTotals.set(reason, (reasonTotals.get(reason) ?? 0) + 1);
    }
    const topReasons = [...reasonTotals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);
    const summary =
      [
        readyCount > 0 && `${readyCount} without warnings`,
        cautionCount > 0 && `${cautionCount} with warnings`,
      ]
        .filter(Boolean)
        .join(", ") || noFreeCandidates(ranked);
    return { summary, topReasons };
  }, [shift, openCheck.data, roster, policy]);

  useAnnouncement(
    `Open shift: ${positionWithSlot(shift)}, ${dayTitle(shift.schedule_date)} ${boardShiftClock(shift)}. ${openExplainer ? openExplainer.summary : ""}`,
    "polite",
    shift.id,
  );

  return (
    <section
      ref={panelRef}
      className="draft-open-panel is-anchored"
      role="dialog"
      aria-label="Open shift cover details"
      style={pos ? { left: pos.left, top: pos.top } : undefined}
    >
      <div className="draft-locks-head">
        <h2 ref={headingRef} tabIndex={-1}>
          Open shift
        </h2>
        <button
          type="button"
          className="btn btn-sm btn-quiet modal-close-btn"
          aria-label="Close open shift details"
          title="Close (Esc)"
          onClick={dismiss}
        >
          <CloseIcon />
        </button>
      </div>
      <p className="draft-open-meta">
        <strong title={positionTitleWithSlot(shift)}>
          {positionWithSlot(shift)}
        </strong>
        {" · "}
        {dayTitle(shift.schedule_date)} {boardShiftClock(shift)}
      </p>
      {shift.locked && (
        <p className="fine-print">
          Locked open. Unlock it to check manual cover.
        </p>
      )}
      {openCheck.error && (
        <LoadError
          message={openCheck.error}
          retryLabel={openCheck.outdated ? "Reload the draft" : undefined}
          disabled={
            openCheck.outdated ? reloadDisabled : candidateRefresh === null
          }
          onRetry={openCheck.outdated ? onReload : openCheck.reload}
        />
      )}
      {openCheck.loading && <p className="muted">Checking manual cover…</p>}
      <div className="draft-open-actions">
        <Link
          className="btn btn-sm"
          to={`${scheduleHref(schedule.id)}&assignment=${encodeURIComponent(shift.id)}`}
          state={KEEP_DRAFT}
        >
          {fresh
            ? shift.locked
              ? "Keep draft & view shift"
              : "Keep draft & open shift"
            : shift.locked
              ? "View on board"
              : "Open to assign"}{" "}
          →
        </Link>
        <button
          type="button"
          className="btn btn-sm"
          aria-disabled={busy || !canEdit}
          onClick={() => {
            if (!busy && canEdit) onToggle(shift);
          }}
        >
          {shift.locked ? "Unlock open shift" : "Lock as open"}
        </button>
      </div>
      {autoReasons.length > 0 && (
        <div className="draft-open-block">
          <b>Why auto-scheduling left it open</b>
          <p>{autoReasons.slice(0, 3).join(" · ")}</p>
          {autoReasons.length > 3 && (
            <details key={shift.id}>
              <summary>{plural(autoReasons.length - 3, "more reason")}</summary>
              <p>{autoReasons.slice(3).join(" · ")}</p>
            </details>
          )}
        </div>
      )}
      {openExplainer && (
        <div className="draft-open-block">
          <b>Manual cover now</b>
          <p>{openExplainer.summary}</p>
          {openExplainer.topReasons.length > 0 && (
            <div className="draft-open-tags">
              {openExplainer.topReasons.map(([reason, count]) => (
                <span key={reason} className="tag tag-warn prewrap">
                  {reason} ({count})
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * An assigned shift toggles its lock. An open shift opens cover details
 * in the sidebar without shifting the board grid.
 */
export function DraftBoard({
  schedule,
  others,
  roster,
  policy,
  weeks,
  onWeeks,
  changed,
  today,
  busy,
  canEdit = true,
  besideFailed,
  onReloadNeighbors,
  onToggle,
  inspectedOpenId,
  onInspectOpen,
}: {
  schedule: Schedule;
  /** The schedules beside a short draft complete the weeks of a long view. */
  others: readonly Schedule[];
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  weeks: PeriodWeeks;
  /** Set when the board pages through the weeks instead of showing all. */
  onWeeks: ((weeks: PeriodWeeks) => void) | undefined;
  /** What the last rebuild changed. */
  changed: ReadonlySet<string>;
  today: string;
  /** Clicks do nothing while a draft is built. */
  busy: boolean;
  /** False while the draft needs reload or its rebuild read is still pending. */
  canEdit?: boolean;
  besideFailed: boolean;
  onReloadNeighbors: (() => void) | null;
  onToggle: (shift: Assignment) => void;
  inspectedOpenId: string | null;
  onInspectOpen: (id: string | null) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const { start_date: start, end_date: end } = schedule;
  const [anchor, setAnchor] = useState(start);
  const [openCollapsed, setOpenCollapsed] = useState(false);
  const toggleOpenCollapsed = useCallback(
    () => setOpenCollapsed((value) => !value),
    [],
  );
  const [pickedId, setPickedId] = useState<string | null>(null);
  const inspectedOpen = useMemo(() => {
    if (!inspectedOpenId) return null;
    const found = roster.get(inspectedOpenId);
    return found && isOpen(found) ? found : null;
  }, [inspectedOpenId, roster]);

  const neighbors = useMemo(
    () => neighboringSchedules(others, schedule),
    [others, schedule],
  );
  const shown = useMemo(
    () =>
      boardWeeks({
        start,
        end,
        weekStart: policy.workweekStart,
        payPeriodStart: policy.twoWeekAnchorDate,
        weeks,
        anchor,
        neighbors,
      }),
    [
      start,
      end,
      policy.workweekStart,
      policy.twoWeekAnchorDate,
      weeks,
      anchor,
      neighbors,
    ],
  );
  const nearby = useNeighborShifts(
    shown?.weeks,
    neighbors,
    roster,
    busy ? null : besideFailed,
  );
  const days = useMemo(() => shown?.days ?? [], [shown]);
  const dates = useMemo(
    () => days.filter((day) => day.inRange).map((day) => day.date),
    [days],
  );
  const overlayDates = useMemo(
    () => days.filter((d) => d.inRange || d.side !== null).map((d) => d.date),
    [days],
  );
  const overlay = useAvailabilityOverlay(true, overlayDates);
  // The strip counts every week, the bottom row the ones in view.
  const coverage = useMemo(
    () =>
      boardCoverage(
        [...roster.rows, ...nearby.assignments],
        shown?.weeks.flatMap((week) => week.dates) ?? [],
        undefined,
      ),
    [roster.rows, nearby.assignments, shown],
  );
  const metrics = useMemo(
    () =>
      computeStaffWindowMetrics(
        (first, last) => assignmentsInRange(roster.rows, first, last),
        dates,
        roster.employeesById,
        policy,
      ),
    [roster, dates, policy],
  );
  const focus = useMemo<BoardFocus | null>(
    () => (changed.size ? { source: "draft", changed } : null),
    [changed],
  );
  const { rows, beside, filterText, setFilter } = useBoardRows({
    view: "employees",
    roster,
    neighbors: {
      assignments: nearby.assignments,
      first: days[0]?.date,
      last: days.at(-1)?.date,
    },
    firstVisible: dates[0],
    lastVisible: dates.at(-1),
    selectedId: inspectedOpen?.id ?? "",
    sourceKey: null,
    targetKey: undefined,
    issueDetails: undefined,
    showDropTargets: false,
    canOpen: false,
    quickFilter: "all",
    hideEmpty: false,
    keepOrder: true,
    keepOpenRow: false,
  });
  const [cardsVersion, setCardsVersion] = useState("");
  const keyboard = useBoardKeys(
    wrapRef,
    rows,
    coverage,
    false,
    true,
    shown?.from ?? 0,
    `${days[0]?.date ?? ""}|${days.length}|${openCollapsed}`,
    (step) => {
      const first = shown && turnedPage(shown, step);
      if (first) setAnchor(first);
    },
    undefined,
    undefined,
    cardsVersion,
  );
  const toggle = useStableHandler((shift: Assignment) => {
    if (busy) return;
    if (isOpen(shift)) {
      onInspectOpen(inspectedOpenId === shift.id ? null : shift.id);
      return;
    }
    if (!canEdit) return;
    onToggle(shift);
  });
  const actions = useMemo<BoardActions>(
    () => ({
      pickPerson: (id) => setPickedId((now) => (now === id ? null : id)),
      chooseEmptyDay: nothing,
      dragOverCell: nothing,
      leaveCell: nothing,
      dropOnCell: nothing,
    }),
    [],
  );
  const lit = useMemo(
    () => (pickedId === null ? null : new Set([pickedId])),
    [pickedId],
  );
  const span = dateSpanLabel(dates[0] ?? start, dates.at(-1) ?? end);
  return (
    <div className="board has-grid draft-board">
      {onWeeks && shown && (
        <WeekStrip
          weeks={shown.weeks}
          endDate={end}
          coverage={coverage}
          coverageChecked={false}
          neighbors={nearby}
          length={weeks}
          onLength={onWeeks}
          onWeek={(first) => {
            // A tile of a long view opens that one week.
            if (weeks > 2) onWeeks(1);
            setAnchor(first);
          }}
        />
      )}
      {nearby.error && !besideFailed && (
        <LoadError
          message={`The weeks beside this schedule could not be loaded. ${nearby.error}`}
          {...neighborRetry(nearby, onReloadNeighbors)}
        />
      )}
      {overlay.error && (
        <LoadError
          message={`Time off could not be shown on the board. ${overlay.error}`}
          onRetry={overlay.reload}
        />
      )}
      <WeekGrid
        wrapRef={wrapRef}
        keyboard={keyboard}
        label="Draft"
        caption={`Draft for ${span}. ${roster.openRows.length} open. Select an assigned shift to lock or unlock it. Select an open shift to review cover options.`}
        corner={
          <label className="sb-find">
            <SearchIcon />
            <input
              type="search"
              value={filterText}
              placeholder="Find staff"
              aria-label="Find staff"
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (!firstEscape(e.nativeEvent) || !filterText) return;
                e.preventDefault();
                setFilter("");
              }}
            />
          </label>
        }
        busy={busy}
        compact={false}
        days={days}
        weeks={weeks}
        totalColumns
        assignments={roster.rows}
        adjacent={nearby.assignments}
        view="employees"
        today={today}
        rows={rows}
        openCollapsed={openCollapsed}
        onToggleOpenCollapsed={toggleOpenCollapsed}
        beside={beside}
        outsideText={nearby.outsideText}
        coverage={coverage}
        employeesById={roster.employeesById}
        metrics={metrics}
        projected={null}
        issues={undefined}
        fatigue={null}
        ghosts={overlay.ghostMap}
        showAvailable={false}
        focus={focus}
        moves={noMoves}
        markedDate={undefined}
        bands={false}
        pickedId={pickedId}
        litEmployees={lit}
        selectedId={inspectedOpen?.id ?? ""}
        multiSelectedIds={noIds}
        dragging={null}
        dropStatuses={null}
        swapSourceId={undefined}
        canDrag={false}
        canAssign={false}
        canOpen={false}
        canEditDays={false}
        stamping={false}
        onToggleStamps={undefined}
        cards={{
          onSelect: toggle,
          onMultiToggle: undefined,
          onContextMenu: undefined,
          onDragStart: undefined,
          onDragEnd: undefined,
          onDropOnCard: undefined,
          // The board's own arrow keys need the cards to take keys.
          onKeyDown: nothing,
          clickLocks: true,
        }}
        actions={actions}
        onOpenGap={undefined}
        onOpenShift={undefined}
        onDragStartCapture={nothing}
        onCardsVersionChange={setCardsVersion}
      />
      <TimeLegend staff />
    </div>
  );
}
