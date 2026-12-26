import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { Link } from "react-router";
import { SearchIcon } from "../components/icons";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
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
import { KEEP_DRAFT } from "./unkeptDrafts";

const noMoves: ComponentProps<typeof WeekGrid>["moves"] = [];
const noIds: ReadonlySet<string> = new Set();
const nothing = () => undefined;

/**
 * An assigned shift toggles its lock. An open shift shows build notes
 * and current cover options, with a separate lock button.
 */
export function DraftBoard({
  schedule,
  others,
  roster,
  warnings,
  policy,
  weeks,
  onWeeks,
  changed,
  today,
  busy,
  candidateRefresh,
  onReload,
  besideFailed,
  onReloadNeighbors,
  onToggle,
  fresh = false,
}: {
  schedule: Schedule;
  /** The schedules beside a short draft complete the weeks of a long view. */
  others: readonly Schedule[];
  roster: AssignmentIndex;
  warnings: readonly GenerationWarning[] | undefined;
  policy: SchedulingPolicy;
  weeks: PeriodWeeks;
  /** Set when the board pages through the weeks instead of showing all. */
  onWeeks: ((weeks: PeriodWeeks) => void) | undefined;
  /** What the last rebuild changed. */
  changed: ReadonlySet<string>;
  today: string;
  /** Clicks do nothing while a draft is built. */
  busy: boolean;
  /** Pause checks even when more lock clicks can still be queued. */
  candidateRefresh: number | null;
  onReload: () => void;
  besideFailed: boolean;
  onReloadNeighbors: (() => void) | null;
  onToggle: (shift: Assignment) => void;
  /** True when the draft has not been kept yet. */
  fresh?: boolean;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const inspection = useRef<HTMLElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const { start_date: start, end_date: end } = schedule;
  const [anchor, setAnchor] = useState(start);
  const [openCollapsed, setOpenCollapsed] = useState(false);
  const toggleOpenCollapsed = useCallback(
    () => setOpenCollapsed((value) => !value),
    [],
  );
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [inspectedOpenId, setInspectedOpenId] = useState<string | null>(null);
  const inspectedOpen = useMemo(() => {
    if (!inspectedOpenId) return null;
    const found = roster.get(inspectedOpenId);
    return found && isOpen(found) ? found : null;
  }, [inspectedOpenId, roster]);

  const autoReasons = useMemo(
    () =>
      inspectedOpen
        ? openReasons(inspectedOpen, warnings).map(
            ({ label, count }) => `${label} (${peopleCount(count)})`,
          )
        : [],
    [inspectedOpen, warnings],
  );
  const openCheck = useAssignmentCandidates(
    schedule,
    inspectedOpen,
    candidateRefresh,
  );
  const openExplainer = useMemo(() => {
    if (!inspectedOpen || !openCheck.data) return null;
    const ranked = rankCandidates(
      openCheck.data.candidates,
      inspectedOpen,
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
    return { summary, topReasons, sample: ranked.slice(0, 4) };
  }, [inspectedOpen, openCheck.data, roster, policy]);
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
    selectedId: "",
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
  );
  const toggle = useStableHandler((shift: Assignment) => {
    if (busy) return;
    if (isOpen(shift)) {
      const showing = inspectedOpenId === shift.id;
      setInspectedOpenId(showing ? null : shift.id);
      if (!showing) focusAfterRender(() => inspection.current);
      return;
    }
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
  useAnnouncement(
    inspectedOpen
      ? `Open shift: ${positionWithSlot(inspectedOpen)}, ${dayTitle(inspectedOpen.schedule_date)} ${boardShiftClock(inspectedOpen)}. ${openExplainer ? openExplainer.summary : ""}`
      : null,
    "polite",
    inspectedOpen?.id,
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
      {inspectedOpen && (
        <div
          className="draft-conflict-bar prewrap"
          role="region"
          aria-label="Open shift cover details"
        >
          <div className="draft-conflict-head">
            <div>
              <strong ref={inspection} tabIndex={-1}>
                Open shift ·{" "}
                <span title={positionTitleWithSlot(inspectedOpen)}>
                  {positionWithSlot(inspectedOpen)}
                </span>
                {" · "}
                {dayTitle(inspectedOpen.schedule_date)}{" "}
                {boardShiftClock(inspectedOpen)}
              </strong>
              {inspectedOpen.locked && (
                <span className="fine-print">
                  {" "}
                  Locked open. Unlock it to check manual cover.
                </span>
              )}
              {openCheck.error && (
                <LoadError
                  message={openCheck.error}
                  retryLabel={
                    openCheck.outdated ? "Reload the draft" : undefined
                  }
                  disabled={candidateRefresh === null}
                  onRetry={openCheck.outdated ? onReload : openCheck.reload}
                />
              )}
              {openCheck.loading && (
                <span className="muted"> · Checking manual cover…</span>
              )}
            </div>
            <div className="cluster">
              <Link
                className="btn btn-sm btn-primary"
                to={`${scheduleHref(schedule.id)}&assignment=${encodeURIComponent(inspectedOpen.id)}`}
                state={KEEP_DRAFT}
              >
                {fresh
                  ? inspectedOpen.locked
                    ? "Keep draft & view shift"
                    : "Keep draft & open shift"
                  : inspectedOpen.locked
                    ? "View on board"
                    : "Open to assign"}{" "}
                →
              </Link>
              <button
                type="button"
                className="btn btn-sm"
                aria-disabled={busy}
                onClick={() => {
                  if (!busy) onToggle(inspectedOpen);
                }}
              >
                {inspectedOpen.locked ? "Unlock open shift" : "Lock as open"}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => {
                  setInspectedOpenId(null);
                  focusAfterRender(
                    () =>
                      wrapRef.current?.querySelector<HTMLButtonElement>(
                        `button[data-assignment-id="${CSS.escape(inspectedOpen.id)}"]`,
                      ) ?? wrapRef.current,
                  );
                }}
              >
                Close
              </button>
            </div>
          </div>
          {autoReasons.length > 0 && (
            <div>
              <b>Why auto-scheduling left it open</b>
              {" · "}
              {autoReasons.slice(0, 3).join(" · ")}
              {autoReasons.length > 3 && (
                <details key={inspectedOpen.id}>
                  <summary>
                    {plural(autoReasons.length - 3, "more reason")}
                  </summary>
                  {autoReasons.slice(3).join(" · ")}
                </details>
              )}
            </div>
          )}
          {openExplainer && (
            <div className="draft-conflict-tags">
              <b>Manual cover now</b>
              <span>{openExplainer.summary}</span>
              {openExplainer.topReasons.map(([reason, count]) => (
                <span key={reason} className="tag tag-warn prewrap">
                  {reason} ({count})
                </span>
              ))}
            </div>
          )}
          {openExplainer && openExplainer.sample.length > 0 && (
            <ul className="draft-conflict-list">
              {openExplainer.sample.map((c) => (
                <li key={c.employeeId}>
                  <b>{c.name}</b>{" "}
                  {c.tone === "ready"
                    ? `can be assigned manually · ${c.summary}`
                    : c.tone === "caution"
                      ? `has a warning · ${c.summary}`
                      : whyNot(c)}
                </li>
              ))}
            </ul>
          )}
        </div>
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
      />
      <TimeLegend staff />
    </div>
  );
}
