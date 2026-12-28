import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { shortWeekdays, sundayFirst, weekdayLabels } from "../lib/calendar";
import { positionName } from "../lib/board";
import { hoursText } from "../lib/duration";
import type { Weekday } from "../lib/ipc";
import { isActive as isActivePosition } from "../lib/records";
import { timeOfDayClass } from "../lib/timeOfDay";
import {
  cellHours,
  cellTotal,
  hoursNote,
  mainLine,
  MAX_NEEDED,
  planCellKey,
  shiftTimeOfDay,
  TYPING_GAP_MS,
  type Cell,
  type CoveragePosition,
  type NeedLine,
  type PlanMatrixCell,
  type ShiftsById,
} from "./weeklyNeedsData";

export interface DayTotals {
  readonly day: Weekday;
  /** Why the day can't be shown, such as "No plan", or "". */
  readonly missing: string;
  /** The day's default coverage plan. */
  readonly plan: string;
  readonly shifts: number;
  readonly minutes: number;
}

export interface PlanMatrixColumn {
  readonly id: string;
  readonly label: string;
  readonly srLabel?: string | undefined;
  readonly title?: string | undefined;
  readonly badge?: string | undefined;
  readonly missing?: string | undefined;
  readonly locked?: boolean | undefined;
  readonly isWeekend?: boolean | undefined;
  readonly isSelected?: boolean | undefined;
  readonly shifts: number;
  readonly minutes: number;
  readonly onSelectHeader?: (() => void) | undefined;
  readonly headerActions?: ReactNode;
}

/**
 * Shared Position × Plan matrix grid used for both Normal week (7 weekdays)
 * and Holiday / Alternative coverage plans.
 */
export function PlanMatrixGrid({
  gridRef,
  ariaLabel,
  positions,
  columns,
  linesAt,
  savedTotal,
  shifts,
  active,
  onActive,
  onNumber,
  onFillRow,
  onOpen,
  locked,
  showTotalColumn = false,
  hoursNoteFor,
}: {
  gridRef: RefObject<HTMLTableElement | null>;
  ariaLabel: string;
  positions: readonly CoveragePosition[];
  columns: readonly PlanMatrixColumn[];
  linesAt: (columnId: string, positionId: string) => readonly NeedLine[];
  savedTotal: (cell: PlanMatrixCell) => number | null;
  shifts: ShiftsById;
  active: PlanMatrixCell | null;
  onActive: (cell: PlanMatrixCell) => void;
  onNumber: (
    cell: PlanMatrixCell,
    total: number,
    from: readonly NeedLine[],
    typedAt?: number,
  ) => void;
  onFillRow:
    | ((
        positionId: string,
        fromColumnId: string,
        targetColumnIds: readonly string[],
      ) => void)
    | undefined;
  onOpen: (cell: PlanMatrixCell) => void;
  locked: boolean;
  showTotalColumn?: boolean | undefined;
  hoursNoteFor?: ((positionId: string) => string) | undefined;
}) {
  const typed = useRef<{
    key: string;
    text: string;
    at: number;
    from: readonly NeedLine[];
  } | null>(null);
  useLayoutEffect(() => {
    if (locked) typed.current = null;
  }, [locked]);
  const [fillDrag, setFillDrag] = useState<{
    pointerId: number;
    positionId: string;
    fromIdx: number;
    toIdx: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (!fillDrag) return;
    const cancel = () => setFillDrag(null);
    const finish = (event: PointerEvent) => {
      const cur = fillDrag;
      if (event.pointerId !== cur.pointerId) return;
      cancel();
      if (
        locked ||
        event.type !== "pointerup" ||
        !onFillRow ||
        cur.fromIdx === cur.toIdx
      )
        return;
      const lo = Math.min(cur.fromIdx, cur.toIdx);
      const hi = Math.max(cur.fromIdx, cur.toIdx);
      const fromCol = columns[cur.fromIdx];
      if (!fromCol || fromCol.missing || fromCol.locked) return;
      const targets = columns
        .slice(lo, hi + 1)
        .filter((c) => !c.missing && !c.locked && c.id !== fromCol.id)
        .map((c) => c.id);
      if (targets.length > 0) onFillRow(cur.positionId, fromCol.id, targets);
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", cancel);
    };
  }, [fillDrag, columns, onFillRow, locked]);

  const openCols = columns.filter((c) => !c.missing).map((c) => c.id);
  const colById = new Map(columns.map((c) => [c.id, c]));
  const incomplete = columns.some((c) => c.missing === "Not loaded");
  const stop =
    active ??
    (positions[0] && openCols[0]
      ? { positionId: positions[0].id, columnId: openCols[0] }
      : null);

  function focusCell(cell: PlanMatrixCell) {
    gridRef.current
      ?.querySelector<HTMLElement>(
        `[data-cell="${CSS.escape(planCellKey(cell))}"]`,
      )
      ?.focus();
  }
  const posById = new Map(positions.map((p) => [p.id, p]));
  function isCellLocked(columnId: string) {
    return locked || Boolean(colById.get(columnId)?.locked);
  }
  function step(cell: PlanMatrixCell, by: number) {
    typed.current = null;
    if (isCellLocked(cell.columnId)) return;
    const lines = linesAt(cell.columnId, cell.positionId);
    const position = posById.get(cell.positionId);
    const retired = position ? !isActivePosition(position) : false;
    // Split cells combine multiple shifts; open Choose shifts so the user picks
    // which shift changes instead of silently bumping one shift line.
    if (lines.length > 1 && !retired) {
      onOpen(cell);
      return;
    }
    const total = cellTotal(lines) + by;
    if (total >= 0 && (by < 0 || total <= MAX_NEEDED))
      onNumber(cell, total, lines);
  }
  function move(cell: PlanMatrixCell, down: number, across: number) {
    const row = positions.findIndex((p) => p.id === cell.positionId) + down;
    const column = openCols.indexOf(cell.columnId) + across;
    const position =
      positions[Math.min(positions.length - 1, Math.max(0, row))];
    const columnId =
      openCols[Math.min(openCols.length - 1, Math.max(0, column))];
    if (position && columnId) focusCell({ positionId: position.id, columnId });
  }
  function onKeyDown(event: KeyboardEvent, cell: PlanMatrixCell) {
    if (event.altKey || event.metaKey) return;
    const far = event.ctrlKey ? positions.length : 0;
    const width = openCols.length;
    const cellLocked = isCellLocked(cell.columnId);
    switch (event.key) {
      case "ArrowUp":
        move(cell, -Math.max(1, far), 0);
        break;
      case "ArrowDown":
        move(cell, Math.max(1, far), 0);
        break;
      case "ArrowLeft":
        move(cell, 0, event.ctrlKey ? -width : -1);
        break;
      case "ArrowRight":
        move(cell, 0, event.ctrlKey ? width : 1);
        break;
      case "Home":
        move(cell, -far, -width);
        break;
      case "End":
        move(cell, far, width);
        break;
      case "F2":
        if (!cellLocked) onOpen(cell);
        break;
      default: {
        if (event.ctrlKey) return;
        const lines = linesAt(cell.columnId, cell.positionId);
        if (/^\d$/.test(event.key)) {
          if (cellLocked) return;
          const key = planCellKey(cell);
          const now = event.timeStamp;
          const last = typed.current;
          const goesOn = last?.key === key && now - last.at < TYPING_GAP_MS;
          const text = goesOn ? last.text + event.key : event.key;
          if (Number(text) > MAX_NEEDED) {
            event.preventDefault();
            return;
          }
          const from = goesOn ? last.from : lines;
          typed.current = { key, text, at: now, from };
          onNumber(cell, Number(text), from, now);
        } else if (event.key === "+" || event.key === "=") step(cell, 1);
        else if (event.key === "-" || event.key === "_") step(cell, -1);
        else if (event.key === "Backspace" || event.key === "Delete") {
          typed.current = null;
          if (!cellLocked) onNumber(cell, 0, lines);
        } else return;
      }
    }
    event.preventDefault();
  }

  return (
    <div className="wn-grid-box">
      <div className="wn-grid-scroll">
        <table
          ref={gridRef}
          className={`wn-grid${fillDrag ? " is-filling" : ""}${showTotalColumn ? "" : " is-plan-matrix"}`}
          role="grid"
          aria-label={ariaLabel}
          onBlur={() => {
            typed.current = null;
          }}
        >
          <colgroup>
            <col className="wn-col-position" />
            {columns.map((col) => (
              <col key={col.id} />
            ))}
            {showTotalColumn && <col className="wn-col-week" />}
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Position</th>
              {columns.map((col) => (
                <th
                  key={col.id}
                  scope="col"
                  className={
                    [
                      col.isWeekend ? "is-weekend" : "",
                      col.locked ? "is-locked-col" : "",
                      col.isSelected ? "is-selected-plan" : "",
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  title={col.title || undefined}
                >
                  <div className="wn-col-head">
                    {col.onSelectHeader ? (
                      <button
                        type="button"
                        className="wn-plan-head-btn"
                        aria-pressed={col.isSelected}
                        onClick={col.onSelectHeader}
                      >
                        <span>{col.label}</span>
                        {col.badge && (
                          <small className="wn-plan-badge">{col.badge}</small>
                        )}
                      </button>
                    ) : (
                      <span className="wn-col-head-title">
                        {col.srLabel ? (
                          <>
                            <span aria-hidden="true">{col.label}</span>
                            <span className="visually-hidden">
                              {col.srLabel}
                            </span>
                          </>
                        ) : (
                          <span>{col.label}</span>
                        )}
                        {col.badge && (
                          <small className="wn-plan-badge">{col.badge}</small>
                        )}
                      </span>
                    )}
                    {col.headerActions}
                  </div>
                  {col.missing && <small>{col.missing}</small>}
                </th>
              ))}
              {showTotalColumn && <th scope="col">Week</th>}
            </tr>
          </thead>
          <tbody>
            {positions.map((position) => {
              const rowTotal = columns.reduce(
                (sum, col) => sum + cellTotal(linesAt(col.id, position.id)),
                0,
              );
              const code = position.columnLabel;
              const name = positionName(position);
              const retired = !isActivePosition(position);
              const note = hoursNoteFor ? hoursNoteFor(position.id) : "";
              return (
                <tr key={position.id}>
                  <th
                    scope="row"
                    className={rowTotal || incomplete ? undefined : "is-unused"}
                  >
                    <span className="wn-position">
                      <b
                        title={position.optionLabel}
                        className={code.length > 4 ? "is-name" : undefined}
                      >
                        {code}
                        {!code.includes(name) && (
                          <span className="visually-hidden">, {name}</span>
                        )}
                      </b>
                      {note && (
                        <small>
                          {incomplete && !rowTotal
                            ? ""
                            : note.replaceAll("–", "\u2060–\u2060")}
                        </small>
                      )}
                    </span>
                  </th>
                  {columns.map((col, colIdx) => {
                    const cell: PlanMatrixCell = {
                      columnId: col.id,
                      positionId: position.id,
                    };
                    const isActive =
                      active?.columnId === col.id &&
                      active.positionId === position.id;
                    const inFillPreview =
                      fillDrag !== null &&
                      fillDrag.positionId === position.id &&
                      colIdx >= Math.min(fillDrag.fromIdx, fillDrag.toIdx) &&
                      colIdx <= Math.max(fillDrag.fromIdx, fillDrag.toIdx) &&
                      colIdx !== fillDrag.fromIdx &&
                      !col.locked;
                    const cellLocked = locked || Boolean(col.locked);
                    return (
                      <td
                        key={col.id}
                        className={
                          [
                            col.isWeekend ? "is-weekend" : "",
                            col.locked ? "is-locked-col" : "",
                            col.isSelected ? "is-selected-plan" : "",
                          ]
                            .filter(Boolean)
                            .join(" ") || undefined
                        }
                        onPointerEnter={(event) => {
                          if (
                            fillDrag?.pointerId === event.pointerId &&
                            fillDrag.positionId === position.id &&
                            !col.missing &&
                            !col.locked
                          ) {
                            setFillDrag((cur) =>
                              cur ? { ...cur, toIdx: colIdx } : cur,
                            );
                          }
                        }}
                      >
                        {col.missing ? (
                          <span className="wn-missing">–</span>
                        ) : (
                          <NeedCell
                            id={planCellKey(cell)}
                            label={`${position.columnTitle}, ${col.srLabel ?? col.label}`}
                            lines={linesAt(col.id, position.id)}
                            before={savedTotal(cell)}
                            shifts={shifts}
                            isActive={isActive}
                            isFillPreview={inFillPreview}
                            isStop={
                              stop?.columnId === col.id &&
                              stop.positionId === position.id
                            }
                            locked={cellLocked}
                            retired={retired}
                            onFocus={() => {
                              if (!isActive) onActive(cell);
                            }}
                            onKeyDown={(event) => onKeyDown(event, cell)}
                            onOpen={() => {
                              focusCell(cell);
                              if (!cellLocked) onOpen(cell);
                            }}
                            onStep={(by) => {
                              step(cell, by);
                              focusCell(cell);
                            }}
                            onStartFill={
                              onFillRow &&
                              !cellLocked &&
                              !retired &&
                              columns.length > 1
                                ? (pointerId) =>
                                    setFillDrag({
                                      pointerId,
                                      positionId: position.id,
                                      fromIdx: colIdx,
                                      toIdx: colIdx,
                                    })
                                : undefined
                            }
                          />
                        )}
                      </td>
                    );
                  })}
                  {showTotalColumn && (
                    <td className="wn-week">{incomplete ? "–" : rowTotal}</td>
                  )}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Shifts needed</th>
              {columns.map((col) => (
                <td
                  key={col.id}
                  className={
                    [
                      col.isWeekend ? "is-weekend" : "",
                      col.locked ? "is-locked-col" : "",
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                >
                  {col.missing ? "–" : col.shifts}
                </td>
              ))}
              {showTotalColumn && (
                <td className="wn-week">
                  {incomplete
                    ? "–"
                    : columns.reduce((sum, col) => sum + col.shifts, 0)}
                </td>
              )}
            </tr>
            <tr>
              <th scope="row">Hours needed</th>
              {columns.map((col) => (
                <td
                  key={col.id}
                  className={
                    [
                      col.isWeekend ? "is-weekend" : "",
                      col.locked ? "is-locked-col" : "",
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                >
                  {col.missing ? "–" : hoursText(col.minutes)}
                </td>
              ))}
              {showTotalColumn && (
                <td className="wn-week">
                  {incomplete
                    ? "–"
                    : hoursText(
                        columns.reduce((sum, col) => sum + col.minutes, 0),
                      )}
                </td>
              )}
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

/** Positions down, days across, one number in each cell, with weekday drag-fill. */
export function NeedsGrid({
  gridRef,
  positions,
  days,
  linesAt,
  savedTotal,
  shifts,
  active,
  onActive,
  onNumber,
  onFillRow,
  onOpen,
  locked,
}: {
  gridRef: RefObject<HTMLTableElement | null>;
  positions: readonly CoveragePosition[];
  /** The seven days, workweek-start first. */
  days: readonly DayTotals[];
  linesAt: (day: Weekday, positionId: string) => readonly NeedLine[];
  /** The saved number of a changed cell, or null for one as saved. */
  savedTotal: (cell: Cell) => number | null;
  shifts: ShiftsById;
  active: Cell | null;
  onActive: (cell: Cell) => void;
  onNumber: (
    cell: Cell,
    total: number,
    from: readonly NeedLine[],
    typedAt?: number,
  ) => void;
  onFillRow:
    | ((
        positionId: string,
        fromDay: Weekday,
        targetDays: readonly Weekday[],
      ) => void)
    | undefined;
  onOpen: (cell: Cell) => void;
  locked: boolean;
}) {
  const columns: PlanMatrixColumn[] = days.map((d) => ({
    id: d.day,
    label: shortWeekdays[sundayFirst.indexOf(d.day)]!,
    srLabel: weekdayLabels[d.day],
    title: d.plan || undefined,
    missing: d.missing || undefined,
    isWeekend: d.day === "saturday" || d.day === "sunday",
    shifts: d.shifts,
    minutes: d.minutes,
  }));

  return (
    <PlanMatrixGrid
      gridRef={gridRef}
      ariaLabel="People needed in a normal week"
      positions={positions}
      columns={columns}
      linesAt={(colId, posId) => linesAt(colId as Weekday, posId)}
      savedTotal={(cell) =>
        savedTotal({
          day: cell.columnId as Weekday,
          positionId: cell.positionId,
        })
      }
      shifts={shifts}
      active={
        active ? { columnId: active.day, positionId: active.positionId } : null
      }
      onActive={(cell) =>
        onActive({ day: cell.columnId as Weekday, positionId: cell.positionId })
      }
      onNumber={(cell, total, from, typedAt) =>
        onNumber(
          { day: cell.columnId as Weekday, positionId: cell.positionId },
          total,
          from,
          typedAt,
        )
      }
      onFillRow={
        onFillRow
          ? (posId, fromId, targetIds) =>
              onFillRow(posId, fromId as Weekday, targetIds as Weekday[])
          : undefined
      }
      onOpen={(cell) =>
        onOpen({ day: cell.columnId as Weekday, positionId: cell.positionId })
      }
      locked={locked}
      showTotalColumn
      hoursNoteFor={(posId) => hoursNote((day) => linesAt(day, posId), shifts)}
    />
  );
}

export function NeedCell({
  id,
  label,
  lines,
  before,
  shifts,
  isActive,
  isFillPreview,
  isStop,
  locked,
  retired,
  onFocus,
  onKeyDown,
  onOpen,
  onStep,
  onStartFill,
}: {
  id: string;
  label: string;
  lines: readonly NeedLine[];
  before: number | null;
  shifts: ShiftsById;
  isActive: boolean;
  isFillPreview: boolean;
  isStop: boolean;
  locked: boolean;
  retired: boolean;
  onFocus: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onOpen: () => void;
  onStep: (by: number) => void;
  onStartFill?: ((pointerId: number) => void) | undefined;
}) {
  const total = cellTotal(lines);
  const main = mainLine(lines);
  const tone = main && shiftTimeOfDay(shifts.get(main.shiftId));
  const times = cellHours(lines, shifts);
  const className = [
    "wn-cell",
    tone && timeOfDayClass[tone],
    isActive && "is-active",
    isFillPreview && "is-fill-preview",
    before !== null && "is-changed",
    lines.length > 1 && "has-split",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={className} title={times ? `${label}: ${times}` : label}>
      {isActive && (
        <button
          type="button"
          className="wn-step is-minus"
          tabIndex={-1}
          aria-label={`One less, ${label}`}
          aria-disabled={locked || total === 0}
          onClick={() => onStep(-1)}
        >
          −
        </button>
      )}
      <button
        type="button"
        className="wn-number"
        data-cell={id}
        tabIndex={isStop ? 0 : -1}
        aria-disabled={locked || retired}
        aria-label={[
          `${label}: ${total}`,
          times,
          before !== null && `not saved, was ${before}`,
          retired && !locked && total > 0 && "Press Delete to clear.",
        ]
          .filter(Boolean)
          .join(", ")}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        onClick={(event) => {
          event.currentTarget.focus();
          if (event.detail === 0) onOpen();
        }}
        onDoubleClick={onOpen}
      >
        {total === 0 && !isActive ? "·" : total}
        {lines.length > 1 && !isActive && (
          <span className="wn-split-badge" aria-hidden="true">
            ×{lines.length}
          </span>
        )}
      </button>
      {isActive && !retired && (
        <button
          type="button"
          className="wn-step is-plus"
          tabIndex={-1}
          aria-label={`One more, ${label}`}
          aria-disabled={locked || total >= MAX_NEEDED}
          onClick={() => onStep(1)}
        >
          +
        </button>
      )}
      {isActive && onStartFill && (
        <span
          role="presentation"
          className="wn-fill-handle"
          title="Drag across columns to copy this cell"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!e.isPrimary || e.button !== 0) return;
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.releasePointerCapture(e.pointerId);
            onStartFill(e.pointerId);
          }}
        />
      )}
    </div>
  );
}
