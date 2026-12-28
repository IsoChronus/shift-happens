import {
  Fragment,
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "react-router";
import { MoreHorizontalIcon } from "../components/icons";
import { useColumnHover } from "../hooks/useColumnHover";
import {
  compactBoardLabels,
  dateSpanLabel,
  isOpen,
  positionTitle,
} from "../lib/board";
import { rangeWithYear, shortWeekdays } from "../lib/calendar";
import type { StaffCircadianProfile } from "../lib/circadian";
import { hoursText } from "../lib/duration";
import type { Employee, TimeOfDay } from "../lib/employees";
import { useLighterLoadIds } from "../lib/lighterLoad";
import { displayFriendlyDate } from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import { scheduleHref, type Assignment, type Schedule } from "../lib/schedules";
import {
  nightsAndWeekends,
  type FatigueHighlight,
  type StaffWindowMetrics,
} from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import { TIMES_OF_DAY, timeOfDayClass, timeOfDayTitle } from "../lib/timeOfDay";
import type { AssignmentIssue } from "../lib/validation";
import type { DayCoverage } from "./boardCoverage";
import {
  boardCellKey,
  type BoardCellMark,
  type BoardFocus,
  type BoardTone,
} from "./boardFocus";
import { staffHoursLine, staffKindLine } from "./boardStaff";
import type { NeighborSide } from "./boardWeeks";
import { Magnet } from "./Magnet";
import type { CellGhost } from "./useAvailabilityOverlay";
import type { BoardDay } from "./useBoardNavigation";
import type { BoardHorizon, BoardLens, BoardView } from "./useBoardPreferences";
import type { useBoardRows } from "./useBoardRows";

const OPEN_INNER_PAD = 2; // .sb-cell padding-block: 1px top + 1px bottom
const OPEN_GAP = 3; // .sb-cell gap: 3px
const OPEN_MORE_FALLBACK_H = 20; // 12px * 1.3 + 2px pad + 2px border
const OPEN_PILL_FALLBACK_H = 20;

/** Fallback vertical chrome matching effective board-new.css selectors before
 * live getComputedStyle measurement of the mounted open-row cells. */
function openTdChromeFor(
  openCollapsed: boolean,
  isFocusedDay: boolean,
  isContextDay: boolean,
  compact: boolean,
  hasSections: boolean,
  weeks: PeriodWeeks,
  narrowBoard: boolean,
) {
  const padY = openCollapsed
    ? 4
    : isFocusedDay
      ? 6
      : isContextDay
        ? 4
        : compact
          ? 2
          : hasSections || weeks >= 4 || (weeks === 2 && narrowBoard)
            ? 4
            : 6;
  return padY + 2;
}

/** Fallback open-shift card minimum height matching board-new.css rules
 * (wide 1W uses min-height: 26px in both comfortable and compact density).
 * Live DOM measurements replace these fallbacks once mounted. */
function openCardFallbackH(
  isFocusedDay: boolean,
  isContextDay: boolean,
  weeks: PeriodWeeks,
  narrowBoard: boolean,
  hasSections: boolean,
) {
  if (isFocusedDay) return 34;
  if (isContextDay) return 24;
  if (weeks === 1) return narrowBoard ? 34 : hasSections ? 28 : 26;
  if (weeks === 2) return hasSections ? 28 : 32;
  return 28;
}

function openStackInnerH(
  cardsCount: number,
  cardH: number,
  extraH: number,
  cellPadY = OPEN_INNER_PAD,
  cellGap = OPEN_GAP,
) {
  const items = cardsCount + (extraH > 0 ? 1 : 0);
  return (
    cellPadY + cardsCount * cardH + extraH + Math.max(0, items - 1) * cellGap
  );
}

const roundPx = (value: number) => Math.round(value * 100) / 100;

interface OpenRowMetrics {
  readonly signature: string;
  readonly tdChromeByDate: ReadonlyMap<string, number>;
  readonly cellPadYByDate: ReadonlyMap<string, number>;
  readonly cellGapByDate: ReadonlyMap<string, number>;
  readonly colWidthByDate: ReadonlyMap<string, number>;
  readonly cardHByKey: ReadonlyMap<string, number>;
  readonly previewHByKey: ReadonlyMap<string, number>;
  readonly dateCardH: ReadonlyMap<string, number>;
  readonly classCardH: ReadonlyMap<string, number>;
  readonly moreHByDate: ReadonlyMap<string, number>;
  readonly pillHByDate: ReadonlyMap<string, number>;
  readonly moreHByWidth: ReadonlyMap<number, number>;
  readonly pillHByWidth: ReadonlyMap<number, number>;
}

const emptyOpenMetrics: OpenRowMetrics = {
  signature: "",
  tdChromeByDate: new Map(),
  cellPadYByDate: new Map(),
  cellGapByDate: new Map(),
  colWidthByDate: new Map(),
  cardHByKey: new Map(),
  previewHByKey: new Map(),
  dateCardH: new Map(),
  classCardH: new Map(),
  moreHByDate: new Map(),
  pillHByDate: new Map(),
  moreHByWidth: new Map(),
  pillHByWidth: new Map(),
};

function sameNumberMap<K>(
  a: ReadonlyMap<K, number>,
  b: ReadonlyMap<K, number>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

function sameOpenMetrics(a: OpenRowMetrics, b: OpenRowMetrics): boolean {
  return (
    a.signature === b.signature &&
    sameNumberMap(a.tdChromeByDate, b.tdChromeByDate) &&
    sameNumberMap(a.cellPadYByDate, b.cellPadYByDate) &&
    sameNumberMap(a.cellGapByDate, b.cellGapByDate) &&
    sameNumberMap(a.colWidthByDate, b.colWidthByDate) &&
    sameNumberMap(a.cardHByKey, b.cardHByKey) &&
    sameNumberMap(a.previewHByKey, b.previewHByKey) &&
    sameNumberMap(a.dateCardH, b.dateCardH) &&
    sameNumberMap(a.classCardH, b.classCardH) &&
    sameNumberMap(a.moreHByDate, b.moreHByDate) &&
    sameNumberMap(a.pillHByDate, b.pillHByDate) &&
    sameNumberMap(a.moreHByWidth, b.moreHByWidth) &&
    sameNumberMap(a.pillHByWidth, b.pillHByWidth)
  );
}

function openPreviewKey(move: Move): string {
  return `${move.assignment.id}:${move.assignment.revision}:${move.caution ? "warning" : ""}`;
}

function medianHeight(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function lookupWidthHeight(
  map: ReadonlyMap<number, number>,
  colWidth: number,
  fallback: number,
): number {
  if (colWidth > 0) {
    const exact = map.get(colWidth);
    if (exact !== undefined) return exact;
    for (const [w, h] of map) {
      if (Math.abs(w - colWidth) <= 2) return h;
    }
  }
  return fallback;
}

interface OpenDayPlan {
  readonly visibleOwn: readonly Assignment[];
  readonly hiddenCount: number;
  readonly firstHiddenId: string | undefined;
  readonly hasCollapsedPill: boolean;
  readonly outerH: number;
}

const noOpenPlans: ReadonlyMap<string, OpenDayPlan> = new Map();
const noOpenCaps: ReadonlyMap<string, number> = new Map();
const noOpenMoves: readonly Move[] = [];

function sameOpenCaps(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>,
): boolean {
  return sameNumberMap(a, b);
}

/** Single per-date open-shift layout decision used by both WeekRow rendering
 * and sticky-row height estimation. Uses live intrinsic card, disclosure, and
 * pill dimensions (with CSS-exact pre-mount fallbacks), accounts for distinct
 * selected/dragged pins before choosing ordinary cards, and honors frozen
 * pre-drag counts while dragging. */
function planOpenDay({
  own,
  near,
  openMoves,
  canMeasure,
  dayInnerBudget,
  frozenCap,
  openCollapsed,
  isExpanded,
  selectedId,
  draggingId,
  cardHeightOf,
  previewHeightOf,
  fallbackCardH,
  moreH,
  pillH,
  cellPadY,
  cellGap,
  tdChrome,
}: {
  own: readonly Assignment[];
  near: readonly Assignment[];
  openMoves: readonly Move[];
  canMeasure: boolean;
  dayInnerBudget: number;
  frozenCap: number | null;
  openCollapsed: boolean;
  isExpanded: boolean;
  selectedId: string;
  draggingId: string | null;
  cardHeightOf: (a: Assignment) => number;
  previewHeightOf: (move: Move) => number;
  fallbackCardH: number;
  moreH: number;
  pillH: number;
  cellPadY: number;
  cellGap: number;
  tdChrome: number;
}): OpenDayPlan {
  const pinnedIds = new Set<string>();
  if (selectedId && own.some((a) => a.id === selectedId)) {
    pinnedIds.add(selectedId);
  }
  if (draggingId && own.some((a) => a.id === draggingId)) {
    pinnedIds.add(draggingId);
  }

  if (openCollapsed) {
    const visibleOwn =
      pinnedIds.size > 0 ? own.filter((a) => pinnedIds.has(a.id)) : none;
    const count = own.length + near.length;
    const hasCollapsedPill = count > visibleOwn.length;
    let cardsSum = 0;
    for (const a of visibleOwn) cardsSum += cardHeightOf(a);
    const items = visibleOwn.length + (hasCollapsedPill ? 1 : 0);
    const innerH =
      visibleOwn.length > 0
        ? cellPadY +
          cardsSum +
          (hasCollapsedPill ? pillH : 0) +
          Math.max(0, items - 1) * cellGap
        : hasCollapsedPill
          ? Math.max(28, cellPadY + pillH)
          : 28;
    return {
      visibleOwn,
      hiddenCount: 0,
      firstHiddenId: undefined,
      hasCollapsedPill,
      outerH: Math.ceil(innerH + tdChrome),
    };
  }

  let movesSum = 0;
  for (const move of openMoves) movesSum += previewHeightOf(move);
  let nearSum = 0;
  for (const a of near) nearSum += cardHeightOf(a);
  let ownAllSum = 0;
  for (const a of own) ownAllSum += cardHeightOf(a);
  const moveLen = openMoves.length;
  const uncappedItems = moveLen + own.length + near.length;
  const uncappedInnerH =
    uncappedItems > 0
      ? cellPadY +
        movesSum +
        ownAllSum +
        nearSum +
        Math.max(0, uncappedItems - 1) * cellGap
      : fallbackCardH + cellPadY;

  const capLimit = frozenCap !== null ? frozenCap : canMeasure ? null : 2;
  const isUncapped =
    isExpanded ||
    moveLen > 0 ||
    own.length <= 2 ||
    (capLimit !== null
      ? own.length <= capLimit
      : uncappedInnerH <= dayInnerBudget + 0.01);

  let visibleOwn: readonly Assignment[];
  if (isUncapped) {
    visibleOwn = own;
  } else if (capLimit !== null) {
    const ordinaryLimit = Math.max(0, Math.max(2, capLimit) - pinnedIds.size);
    let ordinaryTaken = 0;
    const chosen: Assignment[] = [];
    for (const a of own) {
      if (pinnedIds.has(a.id)) {
        chosen.push(a);
      } else if (ordinaryTaken < ordinaryLimit) {
        chosen.push(a);
        ordinaryTaken += 1;
      }
    }
    visibleOwn = chosen;
  } else {
    const chosenIds = new Set<string>(pinnedIds);
    let pinnedSum = 0;
    for (const a of own) {
      if (pinnedIds.has(a.id)) pinnedSum += cardHeightOf(a);
    }
    let usedH =
      cellPadY +
      moreH +
      nearSum +
      near.length * cellGap +
      pinnedSum +
      pinnedIds.size * cellGap;
    for (const a of own) {
      if (chosenIds.has(a.id)) continue;
      if (chosenIds.size + 1 >= own.length) break;
      const step = cardHeightOf(a) + cellGap;
      if (chosenIds.size < 2 || usedH + step <= dayInnerBudget + 0.01) {
        chosenIds.add(a.id);
        usedH += step;
      } else {
        break;
      }
    }
    visibleOwn = own.filter((a) => chosenIds.has(a.id));
  }

  const hiddenCount = own.length - visibleOwn.length;
  let firstHiddenId: string | undefined;
  if (hiddenCount > 0) {
    const visibleIds = new Set(visibleOwn.map((a) => a.id));
    firstHiddenId = own.find((a) => !visibleIds.has(a.id))?.id;
  }
  let shownOwnSum = 0;
  for (const a of visibleOwn) shownOwnSum += cardHeightOf(a);
  const totalCards = moveLen + visibleOwn.length + near.length;
  const totalItems = totalCards + (hiddenCount > 0 ? 1 : 0);
  const innerH =
    totalCards > 0
      ? cellPadY +
        movesSum +
        shownOwnSum +
        nearSum +
        (hiddenCount > 0 ? moreH : 0) +
        Math.max(0, totalItems - 1) * cellGap
      : fallbackCardH + cellPadY;
  return {
    visibleOwn,
    hiddenCount,
    firstHiddenId,
    hasCollapsedPill: false,
    outerH: Math.ceil(innerH + tdChrome),
  };
}

export type BoardRow = ReturnType<typeof useBoardRows>["rows"][number];
type ByDate = ReadonlyMap<string, readonly Assignment[]>;
type CardHandlers = Pick<
  Parameters<typeof Magnet>[0],
  | "onSelect"
  | "onMultiToggle"
  | "onContextMenu"
  | "onDragStart"
  | "onDragEnd"
  | "onDropOnCard"
  | "onKeyDown"
  | "clickLocks"
>;

/** Never changes, so a row only redraws for what it shows. */
export interface BoardActions {
  readonly pickPerson: (employeeId: string) => void;
  /** Left out where a person has no actions. */
  readonly openStaffMenu?: (
    event: MouseEvent<HTMLElement>,
    employeeId: string,
    name: string,
  ) => void;
  readonly chooseEmptyDay: (
    event: MouseEvent<HTMLElement>,
    person: { readonly key: string; readonly label: string },
    date: string,
  ) => void;
  readonly dragOverCell: (event: DragEvent<HTMLElement>, row: string) => void;
  readonly leaveCell: (event: DragEvent<HTMLElement>, row: string) => void;
  readonly dropOnCell: (event: DragEvent<HTMLElement>, row: string) => void;
}

interface Move {
  readonly assignment: Assignment;
  /** Allowed, but only after a confirmation. */
  readonly caution: boolean;
}

/** What a row reads of the focus. The proposed moves are left out: a row gets
 * its own as `incoming` and `leaving`. */
type RowFocus = {
  readonly [
    Part in
      | "source"
      | "reasons"
      | "timeOff"
      | "marks"
      | "flagged"
      | "changed"
      | "weeks"
  ]: BoardFocus[Part] | undefined;
};

/** What every row draws the same way. */
interface Shared {
  readonly days: readonly BoardDay[];
  readonly dayNames: readonly string[];
  readonly weeks: PeriodWeeks;
  /** Hours, nights and weekend shifts at the end of each row. */
  readonly withTotals: boolean;
  readonly boardLens: BoardLens;
  readonly focusedWeekIdx: number;
  readonly bulletScale: number;
  readonly horizon: BoardHorizon;
  readonly compactLabel: ReturnType<typeof compactBoardLabels> | undefined;
  readonly view: BoardView;
  readonly markedDate: string | undefined;
  readonly focus: RowFocus;
  readonly outsideText: ReadonlyMap<string, string>;
  readonly issues: ReadonlyMap<string, AssignmentIssue> | undefined;
  readonly fatigue: ReadonlyMap<string, FatigueHighlight> | null;
  readonly circadian: ReadonlyMap<string, StaffCircadianProfile> | null;
  readonly lighterIds: ReadonlySet<string>;
  readonly openCollapsed: boolean;
  readonly onToggleOpenCollapsed: (() => void) | undefined;
  readonly openRowRef: (el: HTMLTableRowElement | null) => void;
  readonly onExpandOpenDate: (date: string, firstHiddenId?: string) => void;
  readonly ghosts: ReadonlyMap<string, CellGhost>;
  readonly showAvailable: boolean;
  readonly dragging: Assignment | null;
  readonly swapSourceId: string | undefined;
  readonly canDrag: boolean;
  readonly canAssign: boolean;
  readonly canOpen: boolean;
  readonly canEditDays: boolean;
  readonly stamping: boolean;
  readonly onDropBenchEmployee:
    ((shift: Assignment, employeeId: string) => void) | undefined;
  readonly cards: CardHandlers;
  readonly actions: BoardActions;
}

const none: readonly Assignment[] = [];
const letters = ["S", "M", "T", "W", "T", "F", "S"];
function ghostTagText(ghost: CellGhost, short: boolean) {
  if (ghost.kind === "available") {
    if (ghost.label === "Pref") return short ? "★" : "★ Preferred";
    return short ? null : "Available";
  }
  if (ghost.kind === "pto-requested") return short ? "?" : "Asked off";
  if (ghost.kind === "pto-approved") return short ? null : "Time off";
  return short ? null : "Away";
}
function ghostSrLabel(ghost: CellGhost) {
  if (ghost.kind === "available")
    return ghost.label === "Pref" ? "Preferred" : "Available";
  if (ghost.kind === "pto-requested") return "Asked off";
  if (ghost.kind === "pto-approved") return "Time off";
  return "Away";
}

const classes = (...names: (string | false | null | undefined)[]) =>
  names.filter(Boolean).join(" ") || undefined;

/** The first day of a run that belongs to another schedule than the day before. */
const isCut = (days: readonly BoardDay[], index: number) =>
  index > 0 && days[index]!.side !== days[index - 1]!.side;

function dayClasses(days: readonly BoardDay[], index: number, marked: boolean) {
  const day = days[index]!;
  return classes(
    day.weekday === 0 || day.weekday === 6 ? "is-weekend" : "",
    day.startsWeek && "is-week-start",
    isCut(days, index) && "is-cut",
    day.side !== null && "is-neighbor",
    day.side === null && !day.inRange && "is-outside",
    marked && "is-marked-day",
  );
}

const markSigns: Record<BoardTone, string> = {
  ready: "✓",
  caution: "!",
  off: "–",
};

/** What a tool offers for one day of one person. */
export function CellMark({
  mark,
  boardKey,
  short,
}: {
  mark: BoardCellMark;
  boardKey: string;
  /** A day too narrow for words. They go to the tooltip. */
  short: boolean;
}) {
  const words =
    mark.title ?? (mark.note ? `${mark.label}, ${mark.note}` : mark.label);
  const title = mark.title || short ? words : undefined;
  const label = (short && mark.short) || mark.label;
  const sign = short && !mark.short && label.length > 3;
  const text = sign ? (
    <b aria-hidden="true">{markSigns[mark.tone]}</b>
  ) : (
    <>
      <b>{label}</b>
      {mark.note && !short && <small>{mark.note}</small>}
    </>
  );
  const className = `sb-mark is-${mark.tone}`;
  return mark.action ? (
    <button
      type="button"
      className={className}
      data-board-key={boardKey}
      tabIndex={-1}
      aria-label={mark.action.label}
      aria-disabled={mark.action.disabled || undefined}
      title={title}
      onClick={(event) => {
        // The second click of a double click may already meet the next shift.
        if (event.detail < 2 && !mark.action?.disabled) mark.action?.onSelect();
      }}
    >
      {text}
    </button>
  ) : (
    <span className={className} title={title}>
      {text}
      {sign && <span className="visually-hidden">{words}</span>}
    </span>
  );
}

const WeekRow = memo(function WeekRow({
  row,
  beside,
  incoming,
  leaving,
  employee,
  metrics,
  projected,
  selectedId,
  multiSelected,
  dimmed,
  picked,
  lit,
  tone,
  dropStatus,
  openInWindow,
  openDayPlans,
  shared,
}: {
  row: BoardRow;
  /** The neighboring schedules' shifts of this row. */
  beside: ByDate | undefined;
  /** Shifts a proposal would give to this row. */
  incoming: ReadonlyMap<string, readonly Move[]> | undefined;
  /** Its own shifts that a proposal would take away. */
  leaving: ReadonlySet<string> | undefined;
  employee: Employee | undefined;
  metrics: StaffWindowMetrics | undefined;
  projected: StaffWindowMetrics | undefined;
  /** Empty unless this row holds the selected shift. */
  selectedId: string;
  multiSelected: ReadonlySet<string> | undefined;
  dimmed: boolean;
  picked: boolean;
  lit: boolean;
  tone: BoardTone | undefined;
  dropStatus: "eligible" | "requires_confirmation" | "blocked" | undefined;
  /** Null when only days of the schedules beside this one are in view. */
  openInWindow: number | null;
  /** Per-date open-shift visibility plan (supplied only to the open row). */
  openDayPlans: ReadonlyMap<string, OpenDayPlan> | undefined;
  shared: Shared;
}) {
  const {
    days,
    dayNames,
    weeks,
    withTotals,
    horizon,
    view,
    markedDate,
    focus,
    issues,
    fatigue,
    ghosts,
    dragging,
    cards,
    actions,
  } = shared;
  const { openStaffMenu } = actions;
  const staff = view === "employees";
  const person = staff && !row.open;
  const short = weeks > 2;
  // The day a shift needs someone gets a column wide enough for words.
  const askedDate = focus.source === "gap" ? markedDate : undefined;
  const reason = person ? focus.reasons?.get(row.key) : undefined;
  const timeOff = person
    ? focus.timeOff?.filter((entry) => entry.employeeId === row.key)
    : undefined;
  const ghostAt = (index: number) => {
    const day = days[index];
    if (
      !person ||
      !day ||
      row.allByDate.has(day.date) ||
      beside?.has(day.date) ||
      (!day.inRange && day.side === null)
    )
      return undefined;
    const ghost = ghosts.get(boardCellKey(row.key, day.date));
    return ghost?.kind === "available" && !shared.showAvailable
      ? undefined
      : ghost;
  };
  const ownDays = days.some((day) => day.inRange);
  const circadianProfile = person ? shared.circadian?.get(row.key) : undefined;
  const isLighterLoad = person && shared.lighterIds.has(row.key);
  const shownMetrics = projected ?? metrics;
  const targetMin = shownMetrics?.targetMinutes ?? null;
  const bulletScale = shared.bulletScale;
  const bulletFillPct = shownMetrics
    ? Math.min(100, (shownMetrics.visiblePaidMinutes / bulletScale) * 100)
    : 0;
  const bulletTargetPct =
    targetMin !== null ? Math.min(96, (targetMin / bulletScale) * 100) : null;
  const hasOvertime = Boolean(
    (shownMetrics && shownMetrics.overtimeMinutes > 0) ||
    (projected &&
      metrics &&
      projected.workweekOvertimeMinutes > metrics.workweekOvertimeMinutes),
  );
  const line = staffHoursLine(employee, metrics, projected);
  const hoursTitle =
    line.detail ?? (line.alert ? `${line.text} · ${line.alert}` : line.text);
  const names = row.copyNames && [...row.copyNames].join(" / ");
  // Where the full name starts in "Alex M. · Alex Moore", which tells two
  // people called "Alex M." apart.
  const sharedName = employee
    ? row.label.lastIndexOf(` · ${employee.first_name} ${employee.last_name}`)
    : -1;
  const fullNameAt = sharedName + " · ".length;
  const totals =
    person && withTotals
      ? nightsAndWeekends([
          ...[...row.allByDate.values()]
            .flat()
            .filter((a) => !leaving?.has(a.id)),
          ...days
            .flatMap((day) => incoming?.get(day.date) ?? [])
            .map((move) => move.assignment),
        ])
      : null;

  let head: ReactNode;
  if (row.open)
    head = (
      <span className="sb-open-name">
        <button
          type="button"
          className="sb-open-collapse"
          data-board-key="open-toggle"
          tabIndex={-1}
          aria-expanded={!shared.openCollapsed}
          disabled={!shared.onToggleOpenCollapsed}
          title={
            !shared.onToggleOpenCollapsed
              ? "Previewing moves to open shifts"
              : shared.openCollapsed
                ? "Expand pinned open shifts row"
                : "Collapse pinned open shifts row"
          }
          onClick={shared.onToggleOpenCollapsed}
        >
          {shared.openCollapsed ? "▸" : "▾"}
        </button>
        <b>Open shifts</b>
        {openInWindow !== null && (
          <span
            className={`sb-open-count${openInWindow ? "" : " is-none"}`}
            title="Open shifts in the visible days of this schedule"
          >
            {openInWindow}
            <span className="visually-hidden">
              {" "}
              in the visible days of this schedule
            </span>
          </span>
        )}
      </span>
    );
  else if (person)
    head = (
      <>
        <button
          type="button"
          className="sb-person"
          data-board-key={`name-${row.key}`}
          tabIndex={-1}
          aria-pressed={picked}
          title={
            names
              ? `${row.label} · on some shifts as ${names}`
              : `${row.label}. Click to dim everyone else.`
          }
          onClick={() => actions.pickPerson(row.key)}
          onKeyDown={
            openStaffMenu
              ? (event) => {
                  if (
                    event.key === "ContextMenu" ||
                    (event.shiftKey && event.key === "F10") ||
                    (!event.ctrlKey &&
                      !event.altKey &&
                      !event.metaKey &&
                      event.key.toLowerCase() === "m")
                  ) {
                    event.preventDefault();
                    const rect = event.currentTarget.getBoundingClientRect();
                    openStaffMenu(
                      {
                        ...event,
                        type: "click",
                        detail: 0,
                        clientX: rect.left,
                        clientY: rect.bottom + 4,
                        currentTarget: event.currentTarget,
                        preventDefault: () => event.preventDefault(),
                      } as unknown as MouseEvent<HTMLElement>,
                      row.key,
                      row.label,
                    );
                  }
                }
              : undefined
          }
        >
          <span className="sb-person-head">
            <span className="sb-person-name">
              {sharedName > 0 ? (
                <>
                  <span className="sb-shared-name">
                    {row.label.slice(0, fullNameAt)}
                  </span>
                  {row.label.slice(fullNameAt)}
                </>
              ) : (
                row.label
              )}
            </span>
            {circadianProfile && (
              <span
                className={`sb-battery-pip is-${circadianProfile.level}`}
                title={`14-day recovery through ${circadianProfile.through} based on known shifts · ${circadianProfile.recoveryScore}% · ${circadianProfile.quickTurnarounds} quick turns, ${circadianProfile.circadianFlips} flips`}
              >
                {circadianProfile.recoveryScore}%
              </span>
            )}
            {hasOvertime && (
              <span className="sb-strain-pip is-ot" title="Weekly overtime">
                OT
              </span>
            )}
            {!hasOvertime && !circadianProfile && isLighterLoad && (
              <span
                className="sb-strain-pip is-lighter"
                title="Marked for lighter load in Fairness history"
              >
                Lighter
              </span>
            )}
          </span>
          {reason ? (
            <small
              className={`sb-reason is-${reason.tone}`}
              title={reason.text}
            >
              {reason.text}
            </small>
          ) : (
            ownDays && (
              <span
                className="sb-telemetry-line"
                title={hoursTitle || staffKindLine(employee)}
              >
                <small>
                  {short
                    ? projected && line.text.includes("→")
                      ? line.text
                      : shownMetrics
                        ? `${hoursText(shownMetrics.visiblePaidMinutes)}h`
                        : staffKindLine(employee)
                    : line.text}
                  {!short && line.alert && (
                    <>
                      {" "}
                      <b>{line.alert}</b>
                    </>
                  )}
                </small>
              </span>
            )
          )}
        </button>
        {openStaffMenu && (
          <button
            type="button"
            className="sb-person-more"
            aria-label={`Actions for ${row.label}`}
            aria-haspopup="menu"
            title={`Actions for ${row.label}`}
            tabIndex={-1}
            data-board-key={`more-${row.key}`}
            onClick={(event) => openStaffMenu(event, row.key, row.label)}
          >
            <MoreHorizontalIcon />
          </button>
        )}
      </>
    );
  else {
    // Match the shift that supplied the row code, even for a position
    // present only in a neighboring schedule.
    const first = row.items[0] ?? beside?.values().next().value?.[0];
    head = (
      <span className="sb-person">
        <span
          className="sb-person-name"
          title={first ? positionTitle(first) : row.label}
        >
          {row.label}
        </span>
        {ownDays && !short && (
          <small>{plural(row.weekItems.length, "shift")}</small>
        )}
      </span>
    );
  }

  return (
    <tr
      ref={row.open ? shared.openRowRef : undefined}
      className={classes(
        row.open && "is-open-row",
        row.open && shared.openCollapsed && "is-open-collapsed",
        dimmed && "is-dimmed",
        picked && "is-picked",
        lit && "is-lit",
        tone && `is-${tone}`,
        shared.boardLens === "hours" && hasOvertime && "is-lens-ot",
        shared.boardLens === "hours" &&
          !hasOvertime &&
          line.alert &&
          "is-lens-short",
        dropStatus === "eligible" && "is-drop-valid",
        dropStatus === "requires_confirmation" && "is-drop-warn",
        dropStatus === "blocked" && "is-drop-blocked",
      )}
    >
      <th
        scope="row"
        className="sb-name"
        onContextMenu={
          person && openStaffMenu
            ? (event) => openStaffMenu(event, row.key, row.label)
            : undefined
        }
      >
        <div className="sb-name-box">{head}</div>
      </th>
      {days.map((day, index) => {
        const { date } = day;
        const weekIdx = Math.floor(index / 7);
        const isContextDay =
          shared.focusedWeekIdx >= 0 && weekIdx !== shared.focusedWeekIdx;
        const isFocusedDay =
          shared.focusedWeekIdx >= 0 && weekIdx === shared.focusedWeekIdx;
        const cellHorizon: BoardHorizon = isFocusedDay
          ? "1w"
          : isContextDay
            ? "6w"
            : horizon;
        const compactLabel = isFocusedDay ? undefined : shared.compactLabel;
        const cellKey = boardCellKey(row.key, date);
        const own = row.byDate.get(date) ?? none;
        const near = beside?.get(date) ?? none;
        const count = own.length + near.length;
        const benchDrop = day.inRange ? shared.onDropBenchEmployee : undefined;
        const moves = incoming?.get(date);
        const hasCards = Boolean(count || moves);
        const narrow =
          (short || isContextDay) && !isFocusedDay && date !== askedDate;
        const wanted = person ? focus.marks?.get(cellKey) : undefined;
        // The card itself says why the day is taken.
        const mark =
          wanted?.tone === "off" && narrow && hasCards ? undefined : wanted;
        const ghost = moves ? undefined : ghostAt(index);
        const proposedOff = timeOff?.find(
          (entry) => entry.startDate <= date && entry.endDate >= date,
        );
        const canDropHere =
          dragging !== null &&
          shared.canDrag &&
          day.inRange &&
          staff &&
          dragging.schedule_date === date &&
          dropStatus !== "blocked" &&
          (row.open
            ? !dragging.open_shift && shared.canOpen
            : dragging.assigned_employee_id !== row.key &&
              employee !== undefined &&
              shared.canAssign);
        // A filter can hide a shift the person works that day.
        const canChooseDay =
          shared.canEditDays &&
          day.inRange &&
          person &&
          !row.allByDate.has(date) &&
          !moves &&
          !mark?.action &&
          employee !== undefined;
        const startsRun =
          ghost &&
          (index === 0 ||
            ghostAt(index - 1)?.kind !== ghost.kind ||
            ghostAt(index - 1)?.label !== ghost.label);
        const tag = proposedOff
          ? !short && (date === proposedOff.startDate || index === 0)
            ? "Time off"
            : null
          : ghost && startsRun
            ? ghostTagText(ghost, short)
            : null;
        const openPlan = row.open ? openDayPlans?.get(date) : undefined;
        const visibleOwn = openPlan ? openPlan.visibleOwn : own;
        const collapsedPinned = openPlan ? openPlan.visibleOwn : none;
        const hasCollapsedPill = openPlan
          ? openPlan.hasCollapsedPill
          : count > 0;
        const hiddenOpenCount = openPlan ? openPlan.hiddenCount : 0;
        const firstHiddenOpenId = openPlan?.firstHiddenId;
        const renderShiftCard = (a: Assignment) => {
          const issue = issues?.get(a.id);
          const bridge = circadianProfile?.bridgesByShift.get(a.id);
          return (
            <Magnet
              key={a.id}
              assignment={a}
              rowLabel={row.label}
              compactLabel={compactLabel?.(a)}
              view={view}
              horizon={cellHorizon}
              selected={a.id === selectedId}
              multiSelected={multiSelected?.has(a.id) ?? false}
              isMoving={leaving?.has(a.id) ?? false}
              draggable={shared.canDrag}
              isDragging={dragging?.id === a.id}
              isSwapSource={shared.swapSourceId === a.id}
              issueSeverity={
                isOpen(a) && issue?.openOnly ? undefined : issue?.severity
              }
              issueMessages={issue?.messages}
              fatigueHighlight={fatigue?.get(a.id)}
              circadianBridge={bridge}
              ring={
                focus.changed?.has(a.id)
                  ? "changed"
                  : focus.flagged?.has(a.id)
                    ? "flag"
                    : undefined
              }
              stamping={shared.stamping}
              onDropBenchEmployee={
                !a.locked && isOpen(a) ? benchDrop : undefined
              }
              {...cards}
            />
          );
        };
        const cards_ =
          row.open && shared.openCollapsed ? (
            <>
              {collapsedPinned.map(renderShiftCard)}
              {hasCollapsedPill && (
                <button
                  type="button"
                  className="sb-open-day-pill"
                  data-board-key={`open-pill-${date}`}
                  tabIndex={-1}
                  aria-label={`Show ${count} open ${count === 1 ? "shift" : "shifts"} on ${dayNames[index]}`}
                  title="Expand open shifts"
                  onClick={shared.onToggleOpenCollapsed}
                >
                  {collapsedPinned.length > 0
                    ? `+${count - collapsedPinned.length}`
                    : count}
                  <span> open</span>
                </button>
              )}
            </>
          ) : (
            <>
              {moves?.map((move) => (
                <Magnet
                  key={`move-${move.assignment.id}`}
                  previewHolder={row.open ? "Open shift" : row.label}
                  assignment={move.assignment}
                  rowLabel={row.label}
                  compactLabel={compactLabel?.(move.assignment)}
                  view={view}
                  selected={false}
                  horizon={cellHorizon}
                  issueSeverity={move.caution ? "warning" : undefined}
                />
              ))}
              {visibleOwn.map(renderShiftCard)}
              {hiddenOpenCount > 0 && (
                <button
                  type="button"
                  className="sb-open-more-btn"
                  data-board-key={`open-more-${date}`}
                  tabIndex={-1}
                  aria-label={`Show ${hiddenOpenCount} more open ${hiddenOpenCount === 1 ? "shift" : "shifts"} on ${dayNames[index]}`}
                  title={`Show ${hiddenOpenCount} more open ${hiddenOpenCount === 1 ? "shift" : "shifts"}`}
                  onClick={() =>
                    shared.onExpandOpenDate(date, firstHiddenOpenId)
                  }
                >
                  +{hiddenOpenCount}
                  <span> more</span>
                </button>
              )}
              {near.map((a) => (
                <Magnet
                  key={a.id}
                  assignment={a}
                  rowLabel={row.label}
                  compactLabel={compactLabel?.(a)}
                  view={view}
                  horizon={cellHorizon}
                  selected={false}
                  outside={
                    shared.outsideText.get(a.schedule_id) ??
                    "Part of another schedule"
                  }
                />
              ))}
            </>
          );
        // A drop between cards or on the collapsed count must identify one
        // shift. With several cards, require the person to pick one directly.
        const single = row.open && own.length === 1 ? own[0] : null;
        const benchTarget =
          benchDrop && single && !single.locked && isOpen(single)
            ? single
            : null;
        return (
          <td
            key={date}
            data-open-date={row.open ? date : undefined}
            className={classes(
              dayClasses(days, index, date === markedDate),
              isContextDay && "is-context-day",
              isFocusedDay && "is-focused-week-day",
              (proposedOff ||
                ghost?.kind === "pto-approved" ||
                ghost?.kind === "unavailable") &&
                "hatch-off",
              proposedOff && "is-proposed-off",
              ghost?.kind === "pto-requested" && !proposedOff && "hatch-asked",
              ghost?.kind === "available" &&
                (ghost.label === "Pref" ? "is-preferred" : "is-available"),
              ghost && !startsRun && "is-run",
              focus.weeks?.has(cellKey) && person && "is-flagged-week",
              mark && "has-mark",
              mark && hasCards && "has-both",
              canDropHere && "is-drop-target",
            )}
            onDragOver={
              canDropHere
                ? (event) => actions.dragOverCell(event, row.key)
                : benchTarget
                  ? (event) => {
                      if (
                        event.dataTransfer.types.includes(
                          "application/x-shifthappens-bench-employee",
                        )
                      ) {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "copy";
                        event.currentTarget.setAttribute(
                          "data-bench-cell-over",
                          "true",
                        );
                      }
                    }
                  : undefined
            }
            onDragLeave={
              canDropHere
                ? (event) => actions.leaveCell(event, row.key)
                : benchTarget
                  ? (event) => {
                      if (
                        event.relatedTarget instanceof Node &&
                        event.currentTarget.contains(event.relatedTarget)
                      )
                        return;
                      event.currentTarget.removeAttribute(
                        "data-bench-cell-over",
                      );
                    }
                  : undefined
            }
            onDrop={
              canDropHere
                ? (event) => actions.dropOnCell(event, row.key)
                : benchTarget
                  ? (event) => {
                      event.currentTarget.removeAttribute(
                        "data-bench-cell-over",
                      );
                      const empId = event.dataTransfer.getData(
                        "application/x-shifthappens-bench-employee",
                      );
                      if (empId) {
                        event.preventDefault();
                        benchDrop?.(benchTarget, empId);
                      }
                    }
                  : undefined
            }
            onContextMenu={
              canChooseDay && !mark
                ? (event) => {
                    event.preventDefault();
                    actions.chooseEmptyDay(event, row, date);
                  }
                : undefined
            }
          >
            {(hasCards || mark) && (
              <div className="sb-cell">
                {hasCards && cards_}
                {mark && (
                  <CellMark
                    mark={mark}
                    boardKey={`mark-${cellKey}`}
                    short={narrow}
                  />
                )}
              </div>
            )}
            {canChooseDay && !mark ? (
              <button
                type="button"
                className="sb-empty"
                data-board-key={`day-${cellKey}`}
                tabIndex={-1}
                aria-haspopup="menu"
                aria-label={`Assign or add a shift for ${row.label} on ${
                  dayNames[index]
                }${ghost ? `. ${ghost.title}` : ""}`}
                title={ghost?.title}
                onClick={(event) => actions.chooseEmptyDay(event, row, date)}
              >
                {tag ? (
                  <span className="sb-tag">{tag}</span>
                ) : (
                  <span className="sb-plus" aria-hidden="true">
                    +
                  </span>
                )}
              </button>
            ) : (
              (tag || ghost || proposedOff) && (
                <span className="sb-off" title={ghost?.title}>
                  {tag ? (
                    <span className="sb-tag">{tag}</span>
                  ) : (
                    <span className="visually-hidden">
                      {proposedOff ? "Time off" : ghost && ghostSrLabel(ghost)}
                    </span>
                  )}
                </span>
              )
            )}
          </td>
        );
      })}
      {staff &&
        withTotals &&
        (person && ownDays && metrics ? (
          <>
            <td
              className={classes("sb-total is-first", line.alert && "is-short")}
              title={hoursTitle || undefined}
            >
              <span className="sb-total-hours">
                <span>
                  {hoursText((projected ?? metrics).visiblePaidMinutes)}
                </span>
                {shownMetrics && shared.boardLens === "hours" && (
                  <span className="sb-bullet" aria-hidden="true">
                    <span
                      className={`sb-bullet-fill${hasOvertime ? " is-ot" : line.alert ? " is-short" : ""}`}
                      style={{ width: `${bulletFillPct}%` }}
                    />
                    {bulletTargetPct !== null && (
                      <i
                        className="sb-bullet-target"
                        style={{ left: `${bulletTargetPct}%` }}
                      />
                    )}
                  </span>
                )}
              </span>
              {line.alert && (
                <span className="visually-hidden">, {line.alert}</span>
              )}
            </td>
            <td className={classes("sb-total", !totals?.nights && "is-none")}>
              {totals?.nights ?? 0}
            </td>
            <td className={classes("sb-total", !totals?.weekends && "is-none")}>
              {totals?.weekends ?? 0}
            </td>
          </>
        ) : (
          <>
            <td className="sb-total is-first" />
            <td className="sb-total" />
            <td className="sb-total" />
          </>
        ))}
    </tr>
  );
});

/**
 * "10/12". Two parts, so a column too narrow for one line puts the needed
 * number under the filled one.
 */
function FilledOf({ filled, total }: { filled: number; total: number }) {
  return (
    <span className="sb-count">
      <span>{filled}</span>
      <span>/{total}</span>
    </span>
  );
}

const PERIOD_LETTER: Record<TimeOfDay, string> = {
  day: "D",
  evening: "E",
  night: "N",
};

/** Single-row coverage footer (`30px`) with explicit issue dots and compact
 * inline D/E/N shortfall pips when the Coverage lens is active. */
function FilledRows({
  days,
  weeks,
  totals,
  coverage,
  byTime,
  markedDate,
  markedPeriod,
  onOpenGap,
  onOpenShift,
}: {
  days: readonly BoardDay[];
  weeks: PeriodWeeks;
  /** Blank cells under the row totals. */
  totals: number;
  coverage: ReadonlyMap<string, DayCoverage>;
  byTime: boolean;
  markedDate: string | undefined;
  markedPeriod: TimeOfDay | undefined;
  onOpenGap: ((date: string, period: TimeOfDay) => void) | undefined;
  onOpenShift: ((shift: Assignment) => void) | undefined;
}) {
  const blanks = Array.from({ length: totals }, (_, i) => (
    <td
      key={`total-${i}`}
      className={i === 0 ? "sb-total is-first" : "sb-total"}
    />
  ));
  return (
    <tr className="sb-filled">
      <th scope="row" className="sb-name">
        Shifts filled
      </th>
      {days.map((day, index) => {
        const total = coverage.get(day.date);
        const isShort = total !== undefined && total.filled < total.total;
        const text = total?.total ? (
          <FilledOf filled={total.filled} total={total.total} />
        ) : null;
        const shortPeriods = byTime
          ? TIMES_OF_DAY.filter((part) => {
              const slots = total?.periods[part];
              return slots !== undefined && slots.filled < slots.total;
            })
          : [];
        const firstShortPeriod = TIMES_OF_DAY.find((part) => {
          const slots = total?.periods[part];
          return slots !== undefined && slots.filled < slots.total;
        });
        const jump = total?.firstError ?? total?.firstWarning;
        const open =
          !day.inRange || !total
            ? undefined
            : isShort && firstShortPeriod && onOpenGap
              ? () => onOpenGap(day.date, firstShortPeriod)
              : isShort && total.firstOpen && onOpenShift
                ? () => onOpenShift(total.firstOpen!)
                : jump && onOpenShift
                  ? () => onOpenShift(jump)
                  : undefined;
        const issueDot = total?.errors
          ? "is-error"
          : total?.warnings
            ? "is-warn"
            : null;
        const name = `${displayFriendlyDate(day.date)}: ${total?.filled ?? 0} of ${total?.total ?? 0} shifts filled${
          total?.errors
            ? `, ${total.errors} to fix`
            : total?.warnings
              ? `, ${total.warnings} to check`
              : ""
        }`;
        return (
          <td
            key={day.date}
            className={dayClasses(days, index, day.date === markedDate)}
          >
            <div className="sb-filled-cell">
              {open ? (
                <button
                  type="button"
                  className={`fill-count sb-fill-btn${isShort ? " is-short" : ""}${issueDot ? " has-issue" : ""}`}
                  data-board-key={`coverage-${day.date}`}
                  tabIndex={-1}
                  aria-label={name}
                  title={
                    isShort
                      ? weeks > 2 || total?.shortfallHint
                        ? (total?.shortfallHint ?? name)
                        : name
                      : name
                  }
                  onClick={open}
                >
                  {text}
                  {issueDot && (
                    <span
                      className={`sb-fill-dot ${issueDot}`}
                      aria-hidden="true"
                    />
                  )}
                </button>
              ) : (
                text && (
                  <span
                    className={`fill-count${isShort ? " is-short" : ""}`}
                    title={name}
                  >
                    {text}
                  </span>
                )
              )}
              {shortPeriods.length > 0 && weeks <= 2 && (
                <span className="sb-short-pips" aria-hidden={!onOpenGap}>
                  {shortPeriods.map((period) => {
                    const part = total!.periods[period];
                    const missing = part.total - part.filled;
                    const tip = `${displayFriendlyDate(day.date)}, ${timeOfDayTitle[period].toLowerCase()}: ${missing} open`;
                    const pressed =
                      day.date === markedDate && period === markedPeriod;
                    return day.inRange && onOpenGap ? (
                      <button
                        key={period}
                        type="button"
                        className={`sb-short-pip ${timeOfDayClass[period]}`}
                        data-board-key={`band-${period}-${day.date}`}
                        tabIndex={-1}
                        aria-pressed={pressed}
                        aria-label={tip}
                        title={tip}
                        onClick={() => onOpenGap(day.date, period)}
                      >
                        {PERIOD_LETTER[period]}
                      </button>
                    ) : (
                      <span
                        key={period}
                        className={`sb-short-pip ${timeOfDayClass[period]}`}
                        title={tip}
                      >
                        {PERIOD_LETTER[period]}
                      </span>
                    );
                  })}
                </span>
              )}
            </div>
          </td>
        );
      })}
      {blanks}
    </tr>
  );
}

const sideNames: Record<NeighborSide, string> = {
  previous: "previous schedule",
  next: "next schedule",
};

/**
 * Which schedule each run of days belongs to, above the day headings. The dates
 * of a neighboring schedule open it.
 */
function ScheduleLabels({
  days,
  totals,
  schedules,
}: {
  days: readonly BoardDay[];
  totals: number;
  schedules: readonly Schedule[] | undefined;
}) {
  const runs: BoardDay[][] = [];
  days.forEach((day, index) => {
    if (index === 0 || isCut(days, index)) runs.push([]);
    runs.at(-1)!.push(day);
  });
  return (
    <tr className="sb-schedules">
      <td className="sb-name" />
      {runs.map((run, index) => {
        const side = run[0]!.side;
        const shown = side === null ? run.filter((day) => day.inRange) : run;
        const first = shown[0]?.date ?? "";
        const last = shown.at(-1)?.date ?? "";
        const span = first && dateSpanLabel(first, last);
        const near =
          side === null || !schedules
            ? []
            : schedules
                .filter((s) => s.start_date <= last && s.end_date >= first)
                .sort((a, b) => (a.start_date < b.start_date ? -1 : 1));
        const text =
          side === null
            ? "this schedule"
            : `${sideNames[side]}${near.length > 1 ? "s" : ""}`;
        return (
          <th
            key={run[0]!.date}
            colSpan={run.length}
            scope="colgroup"
            className={classes(
              index > 0 && "is-cut",
              side !== null && "is-neighbor",
            )}
            title={span ? `${span}, ${text}` : undefined}
          >
            {span && (
              <span>
                {near.length ? (
                  near.map((s, i) => (
                    <Fragment key={s.id}>
                      {i > 0 && ", "}
                      <Link
                        to={scheduleHref(s.id)}
                        title={`Open ${rangeWithYear(s.start_date, s.end_date)}`}
                      >
                        {dateSpanLabel(
                          s.start_date > first ? s.start_date : first,
                          s.end_date < last ? s.end_date : last,
                        )}
                      </Link>
                    </Fragment>
                  ))
                ) : (
                  <b>{span}</b>
                )}{" "}
                {text}
              </span>
            )}
          </th>
        );
      })}
      {totals > 0 && <td colSpan={totals} className="sb-total is-first" />}
    </tr>
  );
}

/**
 * The board of the new layout: one table for one, two, four or six weeks, with
 * people or positions as rows. Colors only say day, evening or night. What a
 * tool proposes is drawn from `focus` and saves nothing.
 */
export function WeekGrid({
  wrapRef,
  keyboard,
  label,
  caption,
  corner,
  busy,
  compact,
  days,
  weeks,
  totalColumns = false,
  boardLens = "shifts",
  openCollapsed,
  onToggleOpenCollapsed: toggleOpenCollapsed,
  focusedWeekIdx = -1,
  onFocusWeek,
  assignments,
  adjacent,
  view,
  today,
  rows,
  beside,
  outsideText,
  besideSchedules,
  coverage,
  employeesById,
  metrics,
  projected,
  issues,
  fatigue,
  circadian = null,
  ghosts,
  showAvailable,
  focus,
  moves,
  markedDate,
  bands,
  pickedId,
  litEmployees,
  selectedId,
  multiSelectedIds,
  dragging,
  dropStatuses,
  swapSourceId,
  canDrag,
  canAssign,
  canOpen,
  canEditDays,
  stamping,
  onDropBenchEmployee,
  cards,
  actions,
  onOpenGap,
  onOpenShift,
  onDragStartCapture,
  onCardsVersionChange,
}: {
  wrapRef: RefObject<HTMLDivElement | null>;
  keyboard: HTMLAttributes<HTMLDivElement>;
  label: string;
  caption: string;
  /** The search field in the corner. */
  corner: ReactNode;
  busy: boolean;
  compact: boolean;
  days: readonly BoardDay[];
  weeks: PeriodWeeks;
  /** Shows the row totals in one and two weeks too. */
  totalColumns?: boolean;
  boardLens?: BoardLens;
  openCollapsed: boolean;
  onToggleOpenCollapsed: (() => void) | undefined;
  /** Active focused week chunk index when Focus+Context lens is enabled (-1 when off). */
  focusedWeekIdx?: number;
  onFocusWeek?: ((date: string) => void) | undefined;
  /** Qualified, unfiltered shifts for stable card labels. */
  assignments: readonly Assignment[];
  adjacent: readonly Assignment[];
  view: BoardView;
  today: string;
  rows: readonly BoardRow[];
  /** Shifts of the neighboring schedules by row, then date. */
  beside: ReadonlyMap<string, ByDate>;
  outsideText: ReadonlyMap<string, string>;
  /** The neighboring schedules in view, where the board may leave for them. */
  besideSchedules?: readonly Schedule[];
  /** For every day in view, the neighbors' included. */
  coverage: ReadonlyMap<string, DayCoverage>;
  employeesById: ReadonlyMap<string, Employee>;
  metrics: ReadonlyMap<string, StaffWindowMetrics> | null;
  projected: ReadonlyMap<string, StaffWindowMetrics> | null;
  issues: ReadonlyMap<string, AssignmentIssue> | undefined;
  fatigue: ReadonlyMap<string, FatigueHighlight> | null;
  circadian?: ReadonlyMap<string, StaffCircadianProfile> | null | undefined;
  ghosts: ReadonlyMap<string, CellGhost>;
  showAvailable: boolean;
  focus: BoardFocus | null;
  /** Shifts drawn in a new place, with the row they would go to. */
  moves: readonly (Move & { readonly to: string })[];
  markedDate: string | undefined;
  bands: boolean;
  pickedId: string | null;
  /** Null leaves everyone lit. */
  litEmployees: ReadonlySet<string> | null;
  selectedId: string;
  multiSelectedIds: ReadonlySet<string>;
  dragging: Assignment | null;
  dropStatuses:
    | ReadonlyMap<string, "eligible" | "requires_confirmation" | "blocked">
    | null
    | undefined;
  swapSourceId: string | undefined;
  canDrag: boolean;
  canAssign: boolean;
  canOpen: boolean;
  canEditDays: boolean;
  stamping: boolean;
  /** Starts and ends the stamps mode. Retained optional for compatibility. */
  onToggleStamps?: (() => void) | undefined;
  onDropBenchEmployee?:
    ((shift: Assignment, employeeId: string) => void) | undefined;
  cards: CardHandlers;
  actions: BoardActions;
  onOpenGap: ((date: string, period: TimeOfDay) => void) | undefined;
  onOpenShift: ((shift: Assignment) => void) | undefined;
  onDragStartCapture: (event: DragEvent<HTMLElement>) => void;
  onCardsVersionChange?: ((version: string) => void) | undefined;
}) {
  const staff = view === "employees";
  const horizon: BoardHorizon = `${weeks}w`;
  const limit = weeks === 1 ? null : weeks === 2 && focusedWeekIdx < 0 ? 5 : 3;
  const compactLabel = useMemo(
    () =>
      limit === null
        ? undefined
        : compactBoardLabels(assignments, adjacent, !staff, limit),
    [assignments, adjacent, staff, limit],
  );
  const tableRef = useRef<HTMLTableElement>(null);
  const theadRef = useRef<HTMLTableSectionElement>(null);
  const tfootRef = useRef<HTMLTableSectionElement>(null);
  const columnHover = useColumnHover(".sb-schedules, .sb-section", days.length);
  const [headHeight, setHeadHeight] = useState<number | null>(null);
  const [footerHeight, setFooterHeight] = useState<number | null>(null);
  const [openRowEl, setOpenRowEl] = useState<HTMLTableRowElement | null>(null);
  const [openRowHeight, setOpenRowHeight] = useState(0);
  const [openNameHeight, setOpenNameHeight] = useState(0);
  const [wrapHeight, setWrapHeight] = useState(0);
  const [wrapWidth, setWrapWidth] = useState(0);
  const [openMetrics, setOpenMetrics] =
    useState<OpenRowMetrics>(emptyOpenMetrics);
  const [expandedOpenDates, setExpandedOpenDates] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const pendingRevealFocusRef = useRef<string | null>(null);
  const onExpandOpenDate = useMemo(
    () => (date: string, firstHiddenId?: string) => {
      pendingRevealFocusRef.current = firstHiddenId ?? null;
      setExpandedOpenDates((prev) => {
        if (prev.has(date)) return prev;
        const next = new Set(prev);
        next.add(date);
        return next;
      });
    },
    [],
  );
  const lighterIds = useLighterLoadIds();
  const withTotals = totalColumns || weeks > 2;
  const totals = staff && withTotals ? 3 : 0;
  // Shared horizontal bullet scale so all staff meters are comparable across 1W/2W/4W/6W.
  const bulletScale = useMemo(() => {
    let maxVal = 2400 * weeks;
    if (metrics) {
      for (const m of metrics.values()) {
        maxVal = Math.max(maxVal, m.visiblePaidMinutes, m.targetMinutes ?? 0);
      }
    }
    if (projected) {
      for (const m of projected.values()) {
        maxVal = Math.max(maxVal, m.visiblePaidMinutes, m.targetMinutes ?? 0);
      }
    }
    return maxVal;
  }, [metrics, projected, weeks]);
  const hasOpenRow = rows.some((r) => r.open);
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const thead = theadRef.current;
    const tfoot = tfootRef.current;
    if (!thead) return;
    const openNameBox =
      openRowEl?.querySelector<HTMLElement>(
        ":scope > .sb-name > .sb-name-box",
      ) ?? null;
    const sync = () => {
      const h = Math.round(thead.getBoundingClientRect().height);
      if (h > 0) setHeadHeight((cur) => (cur === h ? cur : h));
      const fh = tfoot ? Math.round(tfoot.getBoundingClientRect().height) : 0;
      if (fh > 0) setFooterHeight((cur) => (cur === fh ? cur : fh));
      const oh =
        openRowEl && openRowEl.isConnected
          ? Math.round(openRowEl.getBoundingClientRect().height)
          : 0;
      setOpenRowHeight((cur) => (cur === oh ? cur : oh));
      // Measure the open-row header's intrinsic content box (independent of
      // day-cell heights and --sb-row-h) so wrapped labels/buttons are budgeted
      // without creating a resize feedback loop.
      const onh =
        openNameBox && openNameBox.isConnected
          ? Math.ceil(openNameBox.getBoundingClientRect().height) + 2
          : 0;
      setOpenNameHeight((cur) => (cur === onh ? cur : onh));
      if (wrap) {
        const wh = Math.round(wrap.clientHeight);
        if (wh > 0) setWrapHeight((cur) => (cur === wh ? cur : wh));
        const ww = Math.round(wrap.clientWidth);
        if (ww > 0) setWrapWidth((cur) => (cur === ww ? cur : ww));
      }
    };
    sync();
    const ro = new ResizeObserver(sync);
    if (wrap) ro.observe(wrap);
    ro.observe(thead);
    if (tfoot) ro.observe(tfoot);
    if (openRowEl) ro.observe(openRowEl);
    if (openNameBox) ro.observe(openNameBox);
    return () => ro.disconnect();
  }, [
    wrapRef,
    openRowEl,
    weeks,
    compact,
    days.length,
    openCollapsed,
    bands,
    boardLens,
    focusedWeekIdx,
  ]);

  const openRowData = useMemo(
    () => (hasOpenRow ? rows.find((r) => r.open) : undefined),
    [hasOpenRow, rows],
  );

  const sections = staff ? focus?.sections : undefined;
  const asksWho = staff && focus?.source === "gap";
  const stamps = staff && focus?.source === "stamps";
  const groups = useMemo(() => {
    type Group = {
      id: string;
      title: string | null;
      tone: BoardTone | undefined;
      rows: readonly BoardRow[];
    };
    // While the board asks who can take a shift, the bar above it names the
    // open ones, so the people come first.
    if (!sections?.length) {
      const shown = stamps ? rows.filter((row) => !row.open) : rows;
      return [
        { id: "all", title: null, tone: undefined, rows: shown },
      ] as Group[];
    }
    const byKey = new Map(rows.map((row) => [row.key, row]));
    const open = asksWho ? undefined : byKey.get("open");
    byKey.delete("open");
    const list: Group[] = open
      ? [{ id: "open", title: null, tone: undefined, rows: [open] }]
      : [];
    for (const section of sections) {
      const members: BoardRow[] = [];
      for (const id of section.employeeIds) {
        const row = byKey.get(id);
        // A person can only stand in one place.
        if (!row) continue;
        byKey.delete(id);
        members.push(row);
      }
      if (members.length) list.push({ ...section, rows: members });
    }
    if (byKey.size)
      list.push({
        id: "rest",
        title: list.length > (open ? 1 : 0) ? "Everyone else" : null,
        tone: list.length > (open ? 1 : 0) ? "off" : undefined,
        rows: [...byKey.values()],
      });
    return list;
  }, [rows, sections, asksWho, stamps]);

  const openMovesByDate = useMemo(() => {
    const map = new Map<string, Move[]>();
    for (const move of moves) {
      if (move.to !== "open") continue;
      const date = move.assignment.schedule_date;
      const list = map.get(date);
      if (list) list.push(move);
      else map.set(date, [move]);
    }
    return map;
  }, [moves]);

  const besideOthers = days.some((day) => day.side !== null);
  const shownOpenRow = groups.some((g) => g.rows.some((r) => r.open));
  const staffRowCount = groups.reduce(
    (sum, g) => sum + g.rows.filter((r) => !r.open).length,
    0,
  );
  const sectionHeaderCount = groups.filter((g) => g.title).length;
  const effectiveHeadH = headHeight ?? (besideOthers ? 66 : 42);
  const effectiveFooterH = footerHeight ?? 30;
  const bodyH =
    wrapHeight > 0
      ? Math.max(
          0,
          wrapHeight -
            effectiveHeadH -
            effectiveFooterH -
            sectionHeaderCount * 28,
        )
      : 0;
  const hasSections = Boolean(sections?.length);
  const narrowBoard = wrapWidth > 0 && wrapWidth <= 1230;
  const hasFocusedWeek = focusedWeekIdx >= 0;
  const openScheduleId =
    openRowData?.items[0]?.schedule_id ??
    rows.find((row) => row.items.length > 0)?.items[0]?.schedule_id ??
    "";
  const openMetricsSignature = `${openScheduleId}|${view}|${boardLens}|${totals}|${besideOthers ? 1 : 0}|${weeks}|${compact ? 1 : 0}|${hasSections ? 1 : 0}|${focusedWeekIdx}|${wrapWidth}|${openCollapsed ? 1 : 0}|${days[0]?.date ?? ""}|${days.length}`;
  const activeOpenMetrics =
    openMetrics.signature === openMetricsSignature
      ? openMetrics
      : emptyOpenMetrics;
  // Worst-case vertical chrome on the open-row <td> outside .sb-cell across the
  // rendered days (measured from getComputedStyle once mounted).
  const fallbackOpenRowTdChrome = openCollapsed
    ? 6
    : hasFocusedWeek
      ? 8
      : openTdChromeFor(
          false,
          false,
          false,
          compact,
          hasSections,
          weeks,
          narrowBoard,
        );
  let measuredMaxTdChrome = 0;
  for (const chrome of activeOpenMetrics.tdChromeByDate.values()) {
    if (chrome > measuredMaxTdChrome) measuredMaxTdChrome = chrome;
  }
  const openRowTdChrome =
    measuredMaxTdChrome > 0
      ? Math.ceil(measuredMaxTdChrome)
      : fallbackOpenRowTdChrome;
  const fallbackMaxOpenCardH =
    hasFocusedWeek || (weeks === 1 && narrowBoard)
      ? 34
      : weeks === 2 && !hasSections
        ? 32
        : weeks >= 4 || hasSections
          ? 28
          : 26;
  let maxOpenCardH = fallbackMaxOpenCardH;
  for (const h of activeOpenMetrics.classCardH.values()) {
    if (Math.ceil(h) > maxOpenCardH) maxOpenCardH = Math.ceil(h);
  }
  for (const h of activeOpenMetrics.previewHByKey.values()) {
    if (Math.ceil(h) > maxOpenCardH) maxOpenCardH = Math.ceil(h);
  }
  const fallbackOpenNameMinOuterH =
    (openCollapsed ? 28 : hasSections ? 32 : 34) + 2;
  const openNameMinOuterH =
    openNameHeight > 0 ? openNameHeight : fallbackOpenNameMinOuterH;
  // Effective staff row minimum height matching real CSS rules (including 1px
  // row border, 38px 2W <= 1230px .sb-person, 34px narrow 1W / focused cards).
  const minRowH = hasSections
    ? 33
    : hasFocusedWeek
      ? 43
      : weeks === 2 && narrowBoard
        ? 39
        : weeks === 1 && narrowBoard
          ? compact
            ? 39
            : 43
          : compact
            ? weeks === 2
              ? 37
              : weeks >= 4
                ? 36
                : 35
            : weeks >= 4
              ? 36
              : 42;
  const maxRowH = compact ? Math.max(44, minRowH) : weeks >= 4 ? 64 : 84;
  const openShareLimit = compact ? 0.38 : 0.45;
  // Unified outer-row budget from which the inner .sb-cell cap (--sb-open-max-h)
  // is derived by subtracting openRowTdChrome. Uses full body height when no staff
  // rows are shown (Open only), and keeps at least two staff rows visible when
  // body space allows.
  const minStaffFloor = Math.min(staffRowCount, 2) * minRowH;
  const minReadableOuterH = Math.max(
    openNameMinOuterH,
    maxOpenCardH + OPEN_INNER_PAD + openRowTdChrome,
  );
  const openOuterMaxHeight =
    bodyH > 0
      ? staffRowCount === 0
        ? Math.max(0, bodyH - 2)
        : Math.max(
            Math.min(bodyH, minReadableOuterH),
            Math.min(
              Math.floor(bodyH * openShareLimit),
              Math.max(0, bodyH - minStaffFloor),
            ),
          )
      : undefined;
  const openInnerMaxHeight =
    openOuterMaxHeight !== undefined
      ? Math.max(maxOpenCardH, openOuterMaxHeight - openRowTdChrome)
      : undefined;

  // Compute idle per-date plans and capacities from live measured card,
  // disclosure, pill, and cell dimensions. Retain pre-drag counts while
  // dragging so revealing drop-target staff rows never shrinks visible cards.
  const canMeasureOpen =
    !openCollapsed &&
    bodyH > 0 &&
    openOuterMaxHeight !== undefined &&
    openInnerMaxHeight !== undefined;
  const reservedForStaff = Math.min(staffRowCount, 10) * minRowH;
  const availableOpenOuterBudget =
    openOuterMaxHeight === undefined
      ? 0
      : staffRowCount === 0
        ? openOuterMaxHeight
        : Math.min(openOuterMaxHeight, Math.max(0, bodyH - reservedForStaff));

  const [idleOpenCapsByDate, setIdleOpenCapsByDate] =
    useState<ReadonlyMap<string, number>>(noOpenCaps);
  const isDragging = dragging !== null;
  const frozenCaps = isDragging ? idleOpenCapsByDate : null;

  const { openDayPlans, liveOpenCapsByDate } = useMemo(() => {
    if (!shownOpenRow || !openRowData) {
      return { openDayPlans: noOpenPlans, liveOpenCapsByDate: noOpenCaps };
    }
    const plans = new Map<string, OpenDayPlan>();
    const caps = new Map<string, number>();
    const openBeside = beside.get("open");
    const draggingId = dragging?.id ?? null;
    for (let index = 0; index < days.length; index++) {
      const day = days[index]!;
      const own = openRowData.byDate.get(day.date) ?? none;
      const near = openBeside?.get(day.date) ?? none;
      const openMoves = openMovesByDate.get(day.date) ?? noOpenMoves;
      const weekIdx = Math.floor(index / 7);
      const isFocusedDay = hasFocusedWeek && weekIdx === focusedWeekIdx;
      const isContextDay = hasFocusedWeek && weekIdx !== focusedWeekIdx;
      const dayClass = isFocusedDay
        ? "focused"
        : isContextDay
          ? "context"
          : "normal";
      const fallbackCardH =
        activeOpenMetrics.dateCardH.get(day.date) ??
        activeOpenMetrics.classCardH.get(dayClass) ??
        openCardFallbackH(
          isFocusedDay,
          isContextDay,
          weeks,
          narrowBoard,
          hasSections,
        );
      const tdChrome =
        activeOpenMetrics.tdChromeByDate.get(day.date) ??
        openTdChromeFor(
          openCollapsed,
          isFocusedDay,
          isContextDay,
          compact,
          hasSections,
          weeks,
          narrowBoard,
        );
      const cellPadY =
        activeOpenMetrics.cellPadYByDate.get(day.date) ?? OPEN_INNER_PAD;
      const cellGap = activeOpenMetrics.cellGapByDate.get(day.date) ?? OPEN_GAP;
      const colWidth = activeOpenMetrics.colWidthByDate.get(day.date) ?? 0;
      const narrowCtrlFallback =
        colWidth > 0 && colWidth <= 44 ? 19 : OPEN_MORE_FALLBACK_H;
      const moreH =
        activeOpenMetrics.moreHByDate.get(day.date) ??
        lookupWidthHeight(
          activeOpenMetrics.moreHByWidth,
          colWidth,
          narrowCtrlFallback,
        );
      const pillH =
        activeOpenMetrics.pillHByDate.get(day.date) ??
        lookupWidthHeight(
          activeOpenMetrics.pillHByWidth,
          colWidth,
          colWidth > 0 && colWidth <= 44 ? 19 : OPEN_PILL_FALLBACK_H,
        );
      const dayInnerBudget =
        canMeasureOpen && openInnerMaxHeight !== undefined
          ? Math.max(
              Math.min(
                openInnerMaxHeight,
                openStackInnerH(2, fallbackCardH, 0, cellPadY, cellGap),
              ),
              Math.min(
                openInnerMaxHeight,
                Math.max(0, availableOpenOuterBudget - Math.ceil(tdChrome)),
              ),
            )
          : 0;
      const frozenCap = frozenCaps ? (frozenCaps.get(day.date) ?? 2) : null;
      const plan = planOpenDay({
        own,
        near,
        openMoves,
        canMeasure: canMeasureOpen,
        dayInnerBudget,
        frozenCap,
        openCollapsed,
        isExpanded: expandedOpenDates.has(day.date),
        selectedId,
        draggingId,
        cardHeightOf: (a) =>
          activeOpenMetrics.cardHByKey.get(
            `${day.date}|${a.id}:${a.revision}`,
          ) ?? fallbackCardH,
        previewHeightOf: (move) =>
          activeOpenMetrics.previewHByKey.get(
            `${day.date}|${openPreviewKey(move)}`,
          ) ?? fallbackCardH,
        fallbackCardH,
        moreH,
        pillH,
        cellPadY,
        cellGap,
        tdChrome,
      });
      plans.set(day.date, plan);
      if (!isDragging && !openCollapsed) {
        caps.set(day.date, plan.visibleOwn.length);
      }
    }
    return { openDayPlans: plans, liveOpenCapsByDate: caps };
  }, [
    shownOpenRow,
    openRowData,
    beside,
    days,
    openMovesByDate,
    hasFocusedWeek,
    focusedWeekIdx,
    activeOpenMetrics,
    weeks,
    narrowBoard,
    hasSections,
    compact,
    openCollapsed,
    canMeasureOpen,
    openInnerMaxHeight,
    availableOpenOuterBudget,
    isDragging,
    dragging,
    frozenCaps,
    expandedOpenDates,
    selectedId,
  ]);
  if (
    !isDragging &&
    !openCollapsed &&
    !sameOpenCaps(idleOpenCapsByDate, liveOpenCapsByDate)
  ) {
    setIdleOpenCapsByDate(liveOpenCapsByDate);
  }

  // Measure actual rendered intrinsic card, disclosure, pill, and cell chrome
  // heights directly from the open row so capacity, rendering, and row height
  // estimation agree across widths, fonts, DPIs, and wrapping without loops.
  useLayoutEffect(() => {
    if (!openRowEl || !openRowEl.isConnected || dragging !== null) return;
    const sync = () => {
      if (!openRowEl.isConnected) return;
      const cells = openRowEl.querySelectorAll<HTMLTableCellElement>(
        ":scope > td[data-open-date]",
      );
      if (cells.length === 0) return;
      setOpenMetrics((cur) => {
        const sameSig = cur.signature === openMetricsSignature;
        const tdChromeByDate = new Map<string, number>(
          sameSig ? cur.tdChromeByDate : undefined,
        );
        const cellPadYByDate = new Map<string, number>(
          sameSig ? cur.cellPadYByDate : undefined,
        );
        const cellGapByDate = new Map<string, number>(
          sameSig ? cur.cellGapByDate : undefined,
        );
        const colWidthByDate = new Map<string, number>(
          sameSig ? cur.colWidthByDate : undefined,
        );
        const cardHByKey = new Map<string, number>(
          sameSig ? cur.cardHByKey : undefined,
        );
        // Always rebuild preview heights from live mounted preview wraps so
        // preview replacement (even at equal count), cancellation, or commit
        // immediately invalidates stale preview measurements.
        const previewHByKey = new Map<string, number>();
        const dateCardH = new Map<string, number>(
          sameSig ? cur.dateCardH : undefined,
        );
        const classCardH = new Map<string, number>(
          sameSig ? cur.classCardH : undefined,
        );
        const moreHByDate = new Map<string, number>(
          sameSig ? cur.moreHByDate : undefined,
        );
        const pillHByDate = new Map<string, number>(
          sameSig ? cur.pillHByDate : undefined,
        );
        const moreHByWidth = new Map<number, number>(
          sameSig ? cur.moreHByWidth : undefined,
        );
        const pillHByWidth = new Map<number, number>(
          sameSig ? cur.pillHByWidth : undefined,
        );
        const classSamples = new Map<string, number[]>();

        for (const td of cells) {
          const date = td.dataset.openDate;
          if (!date) continue;
          const dayClass = td.classList.contains("is-focused-week-day")
            ? "focused"
            : td.classList.contains("is-context-day")
              ? "context"
              : "normal";
          const tdStyle = getComputedStyle(td);
          const tdChrome = roundPx(
            (parseFloat(tdStyle.paddingTop) || 0) +
              (parseFloat(tdStyle.paddingBottom) || 0) +
              (parseFloat(tdStyle.borderTopWidth) || 0) +
              (parseFloat(tdStyle.borderBottomWidth) || 0),
          );
          if (tdChrome > 0) tdChromeByDate.set(date, tdChrome);

          const cell = td.querySelector<HTMLElement>(":scope > .sb-cell");
          if (!cell) continue;
          const cellStyle = getComputedStyle(cell);
          const padY = roundPx(
            (parseFloat(cellStyle.paddingTop) || 0) +
              (parseFloat(cellStyle.paddingBottom) || 0),
          );
          const gap = roundPx(parseFloat(cellStyle.rowGap) || 0);
          const colW = Math.round(cell.clientWidth);
          cellPadYByDate.set(date, padY);
          cellGapByDate.set(date, gap);
          if (colW > 0) colWidthByDate.set(date, colW);

          const dateHeights: number[] = [];
          const wraps = cell.querySelectorAll<HTMLElement>(
            ":scope > .sb-card-wrap",
          );
          for (const wrapEl of wraps) {
            const h = roundPx(wrapEl.getBoundingClientRect().height);
            if (h <= 0) continue;
            const previewKey = wrapEl.dataset.previewKey;
            if (previewKey) {
              previewHByKey.set(`${date}|${previewKey}`, h);
              continue;
            }
            const cardId = wrapEl.dataset.cardId;
            const cardRev = wrapEl.dataset.cardRev;
            if (cardId) {
              cardHByKey.set(`${date}|${cardId}:${cardRev ?? ""}`, h);
            }
            dateHeights.push(h);
            let bucket = classSamples.get(dayClass);
            if (!bucket) {
              bucket = [];
              classSamples.set(dayClass, bucket);
            }
            bucket.push(h);
          }
          if (dateHeights.length > 0) {
            dateCardH.set(date, medianHeight(dateHeights));
          }

          const moreBtn = cell.querySelector<HTMLElement>(
            ":scope > .sb-open-more-btn",
          );
          if (moreBtn) {
            const h = roundPx(moreBtn.getBoundingClientRect().height);
            if (h > 0) {
              moreHByDate.set(date, h);
              if (colW > 0) moreHByWidth.set(colW, h);
            }
          } else {
            moreHByDate.delete(date);
          }
          const pillBtn = cell.querySelector<HTMLElement>(
            ":scope > .sb-open-day-pill",
          );
          if (pillBtn) {
            const h = roundPx(pillBtn.getBoundingClientRect().height);
            if (h > 0) {
              pillHByDate.set(date, h);
              if (colW > 0) pillHByWidth.set(colW, h);
            }
          } else {
            pillHByDate.delete(date);
          }
        }

        for (const [dayClass, heights] of classSamples) {
          if (heights.length > 0) {
            classCardH.set(dayClass, medianHeight(heights));
          }
        }

        const next: OpenRowMetrics = {
          signature: openMetricsSignature,
          tdChromeByDate,
          cellPadYByDate,
          cellGapByDate,
          colWidthByDate,
          cardHByKey,
          previewHByKey,
          dateCardH,
          classCardH,
          moreHByDate,
          pillHByDate,
          moreHByWidth,
          pillHByWidth,
        };
        return sameOpenMetrics(cur, next) ? cur : next;
      });
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(openRowEl);
    for (const td of openRowEl.querySelectorAll<HTMLTableCellElement>(
      ":scope > td[data-open-date]",
    )) {
      ro.observe(td);
      const cell = td.querySelector<HTMLElement>(":scope > .sb-cell");
      if (cell) {
        ro.observe(cell);
        const moreBtn = cell.querySelector<HTMLElement>(
          ":scope > .sb-open-more-btn",
        );
        if (moreBtn) ro.observe(moreBtn);
        const pillBtn = cell.querySelector<HTMLElement>(
          ":scope > .sb-open-day-pill",
        );
        if (pillBtn) ro.observe(pillBtn);
      }
    }
    return () => ro.disconnect();
  }, [
    openRowEl,
    openMetricsSignature,
    openDayPlans,
    dragging,
    issues,
    circadian,
  ]);

  const estimatedOpenOuterH = useMemo(() => {
    if (!shownOpenRow || !openRowData) return 0;
    let maxOuterH = openNameMinOuterH;
    for (const plan of openDayPlans.values()) {
      if (plan.outerH > maxOuterH) maxOuterH = plan.outerH;
    }
    return maxOuterH;
  }, [shownOpenRow, openRowData, openNameMinOuterH, openDayPlans]);
  const estimatedOpenH = !shownOpenRow
    ? 0
    : Math.min(openOuterMaxHeight ?? 9999, estimatedOpenOuterH);
  const remainingForRows = Math.max(0, bodyH - estimatedOpenH);
  const rowHeight =
    staffRowCount > 0 && remainingForRows > 0
      ? Math.max(
          minRowH,
          Math.min(maxRowH, Math.floor(remainingForRows / staffRowCount)),
        )
      : minRowH;
  const effectiveCardMinH =
    hasFocusedWeek || (weeks === 1 && narrowBoard)
      ? 34
      : weeks === 2 && !hasSections
        ? 32
        : 30;
  const cardMaxHeight = compact
    ? Math.max(effectiveCardMinH, Math.min(36, rowHeight - 6))
    : Math.max(34, Math.min(weeks >= 4 ? 46 : 56, rowHeight - 10));

  // Signature of every rendered open-shift ID and disclosure control so
  // useBoardKeys invalidates its Home/End order cache and roving tab stop even
  // when total counts stay unchanged (e.g. switching expanded week or pinning).
  const cardsVersion = useMemo(() => {
    if (!shownOpenRow || !openRowData) return "";
    const parts: string[] = [openCollapsed ? "c" : "e"];
    for (const day of days) {
      const plan = openDayPlans.get(day.date);
      if (!plan) continue;
      const ids = plan.visibleOwn.map((a) => a.id).join(",");
      if (ids || plan.hiddenCount > 0 || plan.hasCollapsedPill) {
        parts.push(
          `${day.date}:${ids}:${plan.hiddenCount}:${plan.hasCollapsedPill ? 1 : 0}`,
        );
      }
    }
    return parts.join("|");
  }, [shownOpenRow, openRowData, openCollapsed, days, openDayPlans]);
  useLayoutEffect(() => {
    onCardsVersionChange?.(cardsVersion);
  }, [cardsVersion, onCardsVersionChange]);
  useLayoutEffect(() => {
    const targetId = pendingRevealFocusRef.current;
    if (!targetId) return;
    pendingRevealFocusRef.current = null;
    const root = wrapRef.current;
    if (!root) return;
    const card = root.querySelector<HTMLButtonElement>(
      `button[data-board-key="shift-${CSS.escape(targetId)}"]:enabled`,
    );
    card?.focus();
  }, [expandedOpenDates, wrapRef]);

  const dayNames = useMemo(
    () => days.map((day) => displayFriendlyDate(day.date)),
    [days],
  );
  const {
    onSelect,
    onMultiToggle,
    onContextMenu,
    onDragStart,
    onDragEnd,
    onDropOnCard,
    onKeyDown,
    clickLocks,
  } = cards;
  // By holder and not in `shared`, so a proposal redraws only the rows it
  // changes.
  const leaving = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const { assignment } of moves) {
      // An open card stays as it is until the change is saved.
      const holder = isOpen(assignment)
        ? null
        : assignment.assigned_employee_id;
      if (!holder) continue;
      const ids = map.get(holder);
      if (ids) ids.add(assignment.id);
      else map.set(holder, new Set([assignment.id]));
    }
    return map;
  }, [moves]);
  const incoming = useMemo(() => {
    const map = new Map<string, Map<string, Move[]>>();
    for (const move of moves) {
      const byDate = map.get(move.to) ?? new Map<string, Move[]>();
      map.set(move.to, byDate);
      const date = move.assignment.schedule_date;
      byDate.set(date, [
        ...(byDate.get(date) ?? []),
        move.to === "open"
          ? {
              caution: move.caution,
              assignment: {
                ...move.assignment,
                open_shift: true,
                assigned_employee_id: null,
              },
            }
          : move,
      ]);
    }
    return map;
  }, [moves]);
  // Pointing at a move of two people makes a new `focus` with other moves.
  const source = focus?.source;
  const reasons = focus?.reasons;
  const timeOff = focus?.timeOff;
  const marks = focus?.marks;
  const flagged = focus?.flagged;
  const changed = focus?.changed;
  const flaggedWeeks = focus?.weeks;
  const shared = useMemo<Shared>(
    () => ({
      days,
      dayNames,
      weeks,
      withTotals,
      boardLens,
      focusedWeekIdx,
      bulletScale,
      horizon,
      compactLabel,
      view,
      markedDate,
      focus: {
        source,
        reasons,
        timeOff,
        marks,
        flagged,
        changed,
        weeks: flaggedWeeks,
      },
      outsideText,
      issues,
      fatigue,
      circadian,
      lighterIds,
      openCollapsed,
      onToggleOpenCollapsed: toggleOpenCollapsed,
      openRowRef: setOpenRowEl,
      onExpandOpenDate,
      ghosts,
      showAvailable,
      dragging,
      swapSourceId,
      canDrag,
      canAssign,
      canOpen,
      canEditDays,
      stamping,
      onDropBenchEmployee,
      cards: {
        onSelect,
        onMultiToggle,
        onContextMenu,
        onDragStart,
        onDragEnd,
        onDropOnCard,
        onKeyDown,
        clickLocks,
      },
      actions,
    }),
    [
      days,
      dayNames,
      weeks,
      withTotals,
      boardLens,
      focusedWeekIdx,
      bulletScale,
      horizon,
      compactLabel,
      view,
      markedDate,
      source,
      reasons,
      timeOff,
      marks,
      flagged,
      changed,
      flaggedWeeks,
      outsideText,
      issues,
      fatigue,
      circadian,
      lighterIds,
      openCollapsed,
      toggleOpenCollapsed,
      onExpandOpenDate,
      ghosts,
      showAvailable,
      dragging,
      swapSourceId,
      canDrag,
      canAssign,
      canOpen,
      canEditDays,
      stamping,
      onDropBenchEmployee,
      onSelect,
      onMultiToggle,
      onContextMenu,
      onDragStart,
      onDragEnd,
      onDropOnCard,
      onKeyDown,
      clickLocks,
      actions,
    ],
  );

  // On a narrow board the longest view starts at this schedule, or at the day
  // a tool asks about, and not in the weeks before it.
  const firstOwn = days.find((day) => day.inRange)?.date;
  const focusStart = focusedWeekIdx * 7;
  const focusedDays =
    focusStart < 0 ? 0 : Math.min(7, days.length - focusStart);
  const focusedDate = days[focusStart]?.date;
  const seen =
    markedDate ?? focusedDate ?? (days[0]?.inRange ? undefined : firstOwn);
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !seen || wrap.scrollWidth <= wrap.clientWidth) return;
    const cell = wrap.querySelector<HTMLElement>(`[data-date="${seen}"]`);
    const name = wrap.querySelector<HTMLElement>(".sb-corner");
    if (!cell || !name) return;
    const left = cell.offsetLeft - name.offsetWidth;
    if (
      left < wrap.scrollLeft ||
      cell.offsetLeft + cell.offsetWidth > wrap.scrollLeft + wrap.clientWidth ||
      seen === firstOwn ||
      seen === focusedDate
    )
      wrap.scrollLeft = left;
  }, [wrapRef, seen, firstOwn, focusedDate, weeks]);

  // This schedule's only, like the count in the top row.
  const ownDays = days.filter((day) => day.side === null);
  const openInWindow = ownDays.length
    ? ownDays.reduce((sum, d) => sum + (coverage.get(d.date)?.open ?? 0), 0)
    : null;
  const columns = 1 + days.length + totals;
  return (
    <div
      className="sb-wrap"
      ref={wrapRef}
      {...keyboard}
      tabIndex={-1}
      aria-label={label}
      aria-busy={busy || undefined}
      role="region"
      style={
        {
          ...(headHeight !== null ? { "--sb-head-h": `${headHeight}px` } : {}),
          "--sb-open-h": `${openRowHeight}px`,
          "--sb-foot-h": `${effectiveFooterH}px`,
          ...(openInnerMaxHeight !== undefined
            ? { "--sb-open-max-h": `${openInnerMaxHeight}px` }
            : {}),
          "--sb-row-h": `${rowHeight}px`,
          "--sb-card-max-h": `${cardMaxHeight}px`,
          "--sb-total-count": totals,
          "--sb-context-days": days.length - focusedDays,
          "--sb-focused-days": focusedDays,
        } as React.CSSProperties
      }
      onDragStartCapture={onDragStartCapture}
    >
      <table
        ref={tableRef}
        className={`sb-table is-w${weeks}${compact ? " is-compact" : ""}${besideOthers ? " has-schedules" : ""}${sections?.length ? " has-sections" : ""}${asksWho ? " is-asking" : stamps ? " is-stamping" : ""}${focusedWeekIdx >= 0 ? " is-focus-context" : ""}`}
        data-lens={boardLens}
        aria-label={caption}
        {...columnHover}
      >
        <caption className="visually-hidden">{caption}</caption>
        <colgroup>
          <col className="sb-col-name" />
          {days.map((day, index) => {
            const weekIdx = Math.floor(index / 7);
            const isContextDay =
              focusedWeekIdx >= 0 && weekIdx !== focusedWeekIdx;
            const isFocusedDay =
              focusedWeekIdx >= 0 && weekIdx === focusedWeekIdx;
            return (
              <col
                key={day.date}
                className={classes(
                  asksWho && day.date === markedDate && "sb-col-asked",
                  isContextDay && "sb-col-context",
                  isFocusedDay && "sb-col-focus",
                )}
              />
            );
          })}
          {totals > 0 && <col span={totals} className="sb-col-total" />}
        </colgroup>
        <thead ref={theadRef}>
          {besideOthers && (
            <ScheduleLabels
              days={days}
              totals={totals}
              schedules={besideSchedules}
            />
          )}
          <tr className="sb-days">
            <th className="sb-name sb-corner">{corner}</th>
            {days.map((day, index) => {
              const holiday = coverage.get(day.date)?.holiday;
              const weekIdx = Math.floor(index / 7);
              const isContextDay =
                focusedWeekIdx >= 0 && weekIdx !== focusedWeekIdx;
              const isFocusedDay =
                focusedWeekIdx >= 0 && weekIdx === focusedWeekIdx;
              const useShortLetter =
                (weeks > 2 && !isFocusedDay) || isContextDay;
              return (
                <th
                  key={day.date}
                  scope="col"
                  data-date={day.date}
                  className={classes(
                    dayClasses(days, index, day.date === markedDate),
                    day.date === today && "is-today",
                    holiday && "is-holiday",
                    isContextDay && "is-context-day",
                    isFocusedDay && "is-focused-week-day",
                  )}
                  title={[
                    dayNames[index],
                    day.date === today && "today",
                    holiday,
                    isContextDay &&
                      "Click to expand this week in Focus + Context",
                  ]
                    .filter(Boolean)
                    .join(", ")}
                >
                  {isContextDay && onFocusWeek ? (
                    <button
                      type="button"
                      className="sb-day-focus-btn"
                      data-board-key={`focus-day-${day.date}`}
                      tabIndex={-1}
                      aria-label={`Expand week of ${dayNames[index]}`}
                      onClick={() => onFocusWeek(day.date)}
                    >
                      <span className="sb-day" aria-hidden="true">
                        <span>
                          {useShortLetter
                            ? letters[day.weekday]
                            : shortWeekdays[day.weekday]}
                        </span>{" "}
                        <b>{Number(day.date.slice(8, 10))}</b>
                      </span>
                    </button>
                  ) : (
                    <>
                      <span className="sb-day" aria-hidden="true">
                        <span>
                          {useShortLetter
                            ? letters[day.weekday]
                            : shortWeekdays[day.weekday]}
                        </span>{" "}
                        <b>{Number(day.date.slice(8, 10))}</b>
                        {holiday && (!useShortLetter || isFocusedDay) && (
                          <small>{holiday}</small>
                        )}
                      </span>
                      <span className="visually-hidden">
                        {dayNames[index]}
                        {day.date === today && ", today"}
                        {holiday && `, ${holiday}`}
                      </span>
                    </>
                  )}
                </th>
              );
            })}
            {totals > 0 && (
              <>
                <th scope="col" className="sb-total is-first">
                  Hours
                </th>
                <th scope="col" className="sb-total">
                  Nights
                </th>
                <th
                  scope="col"
                  className="sb-total"
                  title="Weekend shifts"
                  aria-label="Weekend shifts"
                >
                  W&rsquo;ends
                </th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <Fragment key={group.id}>
              {group.title && (
                <tr className={`sb-section is-${group.tone}`}>
                  <th colSpan={columns} scope="rowgroup">
                    <span>
                      <b>{group.title}</b> {group.rows.length}
                    </span>
                  </th>
                </tr>
              )}
              {group.rows.map((row) => {
                const person = staff && !row.open;
                const isPicked = person && row.key === pickedId;
                // In the assign panel's preview, whoever gets a shift.
                const isGiven =
                  person && focus?.source === "assign" && incoming.has(row.key);
                const isLit = person && (litEmployees?.has(row.key) ?? false);
                return (
                  <WeekRow
                    key={row.key}
                    row={row}
                    beside={beside.get(row.key)}
                    incoming={incoming.get(row.key)}
                    leaving={leaving.get(row.key)}
                    employee={person ? employeesById.get(row.key) : undefined}
                    metrics={person ? metrics?.get(row.key) : undefined}
                    projected={person ? projected?.get(row.key) : undefined}
                    selectedId={
                      selectedId &&
                      row.weekItems.some((a) => a.id === selectedId)
                        ? selectedId
                        : ""
                    }
                    multiSelected={
                      multiSelectedIds.size > 0 &&
                      row.weekItems.some((a) => multiSelectedIds.has(a.id))
                        ? multiSelectedIds
                        : undefined
                    }
                    dimmed={
                      person && (litEmployees ? !isLit : group.tone === "off")
                    }
                    picked={isPicked}
                    lit={(isLit || isGiven) && !isPicked}
                    tone={person ? group.tone : undefined}
                    dropStatus={
                      dragging && staff && dropStatuses
                        ? (dropStatuses.get(row.key) ?? "blocked")
                        : undefined
                    }
                    openInWindow={row.open ? openInWindow : null}
                    openDayPlans={row.open ? openDayPlans : undefined}
                    shared={shared}
                  />
                );
              })}
            </Fragment>
          ))}
        </tbody>
        <tfoot ref={tfootRef}>
          <FilledRows
            days={days}
            weeks={weeks}
            totals={totals}
            coverage={coverage}
            byTime={bands}
            markedDate={markedDate}
            markedPeriod={focus?.period}
            onOpenGap={onOpenGap}
            onOpenShift={onOpenShift}
          />
        </tfoot>
      </table>
    </div>
  );
}

/** What the board's colors and patterns mean. */
export function TimeLegend({
  staff,
  showAvailable = false,
}: {
  staff: boolean;
  showAvailable?: boolean | undefined;
}) {
  return (
    <ul className="sb-legend" aria-label="What the colors mean">
      <li>
        <i className="tod-swatch tod-day" aria-hidden="true" /> Day
      </li>
      <li>
        <i className="tod-swatch tod-evening" aria-hidden="true" /> Evening
      </li>
      <li>
        <i className="tod-swatch tod-night" aria-hidden="true" /> Night
      </li>
      <li>
        <i className="tod-swatch is-open" aria-hidden="true" /> Open
      </li>
      {staff && (
        <>
          <li>
            <i className="tod-swatch hatch-off" aria-hidden="true" /> Time off
          </li>
          <li>
            <i className="tod-swatch hatch-asked" aria-hidden="true" /> Asked
            off
          </li>
          {showAvailable && (
            <>
              <li>
                <i
                  className="tod-swatch is-preferred-swatch"
                  aria-hidden="true"
                />{" "}
                Preferred
              </li>
              <li>
                <i
                  className="tod-swatch is-available-swatch"
                  aria-hidden="true"
                />{" "}
                Available
              </li>
            </>
          )}
        </>
      )}
    </ul>
  );
}
