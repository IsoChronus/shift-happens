import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useFocusOnRemoval } from "../hooks/useFocusAfterRender";
import { LoadError, RecordFeedback } from "../RecordControls";
import {
  assignmentsInRange,
  boardShiftClock,
  positionTitleWithSlot,
  positionWithSlot,
  shiftClock,
  type AssignmentIndex,
} from "../lib/board";
import { hoursChange, rankCandidates } from "../lib/candidateRanking";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import { scheduleDays } from "../lib/periods";
import type { Feedback } from "../lib/recordFeedback";
import type { Assignment, Schedule } from "../lib/schedules";
import type { scheduleHours, SchedulingPolicy } from "../lib/schedulingPolicy";
import { useAssignmentCandidates } from "./useAssignmentCandidates";

function openShiftLabel(slot: Assignment, extraNumber: number | undefined) {
  const position = positionWithSlot(slot);
  const name = slot.shift_name_snapshot.replace(shiftClock(slot), "").trim();
  return [
    position,
    boardShiftClock(slot),
    extraNumber && `Extra ${extraNumber}`,
    name === position ? null : name,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * "Free staff": everyone without a shift on a day. With an open shift picked
 * they come in the same order, with the same reasons, as in its own panel.
 */
export const AvailableBenchDrawer = memo(function AvailableBenchDrawer({
  roster,
  hours,
  policy,
  schedule,
  refresh,
  initialDate,
  activeShiftId,
  readOnly,
  disabled,
  hasGrid,
  docked = true,
  feedback,
  busy,
  onReload,
  onAssign,
  onInspectSlot,
  onDateHighlight,
}: {
  roster: AssignmentIndex;
  hours: ReturnType<typeof scheduleHours>;
  policy: SchedulingPolicy;
  schedule: Schedule;
  /** Null while the workspace rereads what decides who can work. */
  refresh: number | null;
  initialDate: string;
  /** Active open shift from the Shift tab, preserved when switching tabs. */
  activeShiftId?: string | undefined;
  readOnly: boolean;
  disabled: boolean;
  hasGrid: boolean;
  docked?: boolean | undefined;
  /** Set when this is a modal drawer, which covers the workspace's message. */
  feedback: Feedback | null;
  busy: boolean;
  onReload: () => void;
  onAssign: (slot: Assignment, employeeId: string) => void;
  onInspectSlot?: ((slot: Assignment, employeeId: string) => void) | undefined;
  /** Highlights the active bench date column on the board while open. */
  onDateHighlight?: ((date: string | null) => void) | undefined;
  onClose: () => void;
}) {
  // Every schedule day has coverage. Building this list from the date
  // range avoids scanning and sorting the roster after each board edit.
  const dates = useMemo(
    () => scheduleDays(schedule.start_date, schedule.end_date),
    [schedule.start_date, schedule.end_date],
  );
  const [date, setDate] = useState(initialDate);
  const [seenInitialDate, setSeenInitialDate] = useState(initialDate);
  const [filter, setFilter] = useState<"all" | "prn_pt" | "night">("all");
  const [targetSlotId, setTargetSlotId] = useState(activeShiftId ?? "");
  const [seenActiveShiftId, setSeenActiveShiftId] = useState(activeShiftId);
  const title = useRef<HTMLHeadingElement>(null);
  const candidateButton = useFocusOnRemoval(title);
  if (initialDate !== seenInitialDate) {
    setSeenInitialDate(initialDate);
    if (initialDate !== date) {
      setDate(initialDate);
      setTargetSlotId(activeShiftId ?? "");
    }
  }
  if (activeShiftId !== seenActiveShiftId) {
    setSeenActiveShiftId(activeShiftId);
    if (activeShiftId) setTargetSlotId(activeShiftId);
  }

  const openCountByDate = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of roster.openRows) {
      if (!r.locked) {
        counts.set(r.schedule_date, (counts.get(r.schedule_date) ?? 0) + 1);
      }
    }
    return counts;
  }, [roster.openRows]);

  useEffect(() => {
    onDateHighlight?.(date);
    return () => onDateHighlight?.(null);
  }, [date, onDateHighlight]);

  const { openOnDay, lockedCount, busyIds, extraNumbers } = useMemo(() => {
    const openOnDay: Assignment[] = [];
    const busyIds = new Set<string>();
    const extraNumbers = new Map<string, number>();
    let lockedCount = 0;
    for (const row of assignmentsInRange(roster.rows, date, date)) {
      // Include filled and locked extras so the others keep their numbers.
      if (row.coverage_item_id === null)
        extraNumbers.set(row.id, extraNumbers.size + 1);
      if (row.assigned_employee_id) busyIds.add(row.assigned_employee_id);
      if (!row.open_shift) continue;
      if (row.locked) lockedCount++;
      else openOnDay.push(row);
    }
    return { openOnDay, lockedCount, busyIds, extraNumbers };
  }, [roster.rows, date]);
  const selectedSlot =
    openOnDay.find((s) => s.id === targetSlotId) ?? openOnDay[0] ?? null;

  const {
    data,
    previous,
    error: readError,
    outdated,
    reload,
  } = useAssignmentCandidates(
    schedule,
    readOnly ? null : selectedSlot,
    refresh,
  );
  const read = data ?? previous;
  const ranked = useMemo(
    () =>
      read && selectedSlot
        ? new Map(
            rankCandidates(read.candidates, selectedSlot, roster, policy).map(
              (choice, place) => [choice.employeeId, { ...choice, place }],
            ),
          )
        : null,
    [read, selectedSlot, roster, policy],
  );

  const metrics = useMemo(
    () =>
      new Map(hours.people.map((row) => [row.employeeId, row.roomOn(date)])),
    [hours, date],
  );
  const bench = useMemo(() => {
    const list = [];
    for (const emp of roster.employeesById.values()) {
      if (busyIds.has(emp.id)) continue;
      if (filter === "prn_pt" && emp.employment_type === "full_time") continue;
      if (filter === "night" && !emp.can_work_night_shift) continue;
      const m = metrics.get(emp.id);
      const scheduled = m?.scheduled ?? 0;
      const headroom = m?.remaining ?? null;
      list.push({ emp, scheduled, headroom, choice: ranked?.get(emp.id) });
    }
    list.sort(
      (a, b) =>
        (a.choice?.place ?? Infinity) - (b.choice?.place ?? Infinity) ||
        (b.headroom ?? -1) - (a.headroom ?? -1) ||
        a.scheduled - b.scheduled ||
        a.emp.display_name.localeCompare(b.emp.display_name),
    );
    return list;
  }, [roster, busyIds, filter, metrics, ranked]);

  const dateIdx = dates.indexOf(date);
  const canPrevDay = dateIdx > 0;
  const canNextDay = dateIdx >= 0 && dateIdx < dates.length - 1;
  const nextOpenDate = useMemo(
    () =>
      dates.find((d) => d > date && (openCountByDate.get(d) ?? 0) > 0) ??
      dates.find((d) => (openCountByDate.get(d) ?? 0) > 0) ??
      null,
    [dates, date, openCountByDate],
  );
  const readyList = bench.filter(({ choice }) => choice?.tone === "ready");
  const uncheckedList = bench.filter(({ choice }) => !choice);
  const cautionList = bench.filter(({ choice }) => choice?.tone === "caution");
  const blockedList = bench.filter(({ choice }) => choice?.tone === "off");
  const availableCount = readyList.length + cautionList.length;

  const renderBenchCard = ({
    emp,
    scheduled,
    headroom,
    choice,
  }: (typeof bench)[number]) => {
    const canDragBench =
      docked &&
      hasGrid &&
      !readOnly &&
      !disabled &&
      !busy &&
      refresh !== null &&
      selectedSlot !== null &&
      data !== null &&
      !!choice &&
      choice.tone !== "off";
    return (
      <div
        className={`bench-card${choice?.tone === "off" ? " is-away hatch-off" : ""}${canDragBench ? " is-draggable" : ""}`}
        key={emp.id}
        draggable={canDragBench}
        title={
          canDragBench
            ? "Drag onto an open shift on the board to assign"
            : undefined
        }
        onDragStart={
          canDragBench
            ? (event) => {
                event.dataTransfer.setData(
                  "application/x-shifthappens-bench-employee",
                  emp.id,
                );
                event.dataTransfer.effectAllowed = "copy";
              }
            : undefined
        }
      >
        {selectedSlot &&
        !readOnly &&
        onInspectSlot &&
        choice?.tone !== "off" ? (
          <button
            ref={candidateButton}
            type="button"
            className="bench-card-main bench-card-btn"
            aria-disabled={disabled || undefined}
            title="Review shift with this person picked"
            onClick={(event) => {
              if (!disabled && event.detail <= 1)
                onInspectSlot(selectedSlot, emp.id);
            }}
          >
            <div className="bench-card-head">
              {canDragBench && (
                <span
                  className="bench-grip"
                  aria-hidden="true"
                  title="Drag onto an open shift on the board"
                >
                  ⋮⋮
                </span>
              )}
              <strong>{emp.display_name}</strong>
              <span className="tag">
                {emp.employment_type === "prn"
                  ? "PRN"
                  : emp.employment_type === "part_time"
                    ? "PT"
                    : "FT"}
              </span>
            </div>
            <div className="fine-print">
              {choice
                ? `${choice.assignable ? `${hoursChange(choice)}, ` : ""}${choice.summary}`
                : metrics.get(emp.id)
                  ? headroom !== null
                    ? `${formatHours(scheduled)} this workweek, ${formatHours(headroom)} straight time left`
                    : `${formatHours(scheduled)} this workweek`
                  : "Work period unavailable"}
            </div>
          </button>
        ) : (
          <div className="bench-card-main">
            <div className="bench-card-head">
              {canDragBench && (
                <span
                  className="bench-grip"
                  aria-hidden="true"
                  title="Drag onto an open shift on the board"
                >
                  ⋮⋮
                </span>
              )}
              <strong>{emp.display_name}</strong>
              <span className="tag">
                {emp.employment_type === "prn"
                  ? "PRN"
                  : emp.employment_type === "part_time"
                    ? "PT"
                    : "FT"}
              </span>
            </div>
            <div className="fine-print">
              {choice
                ? `${choice.assignable ? `${hoursChange(choice)}, ` : ""}${choice.summary}`
                : metrics.get(emp.id)
                  ? headroom !== null
                    ? `${formatHours(scheduled)} this workweek, ${formatHours(headroom)} straight time left`
                    : `${formatHours(scheduled)} this workweek`
                  : "Work period unavailable"}
            </div>
          </div>
        )}
        {selectedSlot && !readOnly && choice?.assignable && (
          <div className="bench-card-actions">
            <button
              ref={candidateButton}
              type="button"
              className="btn btn-sm btn-primary"
              aria-disabled={disabled || !data || undefined}
              onClick={(event) => {
                if (!disabled && data && event.detail <= 1)
                  onAssign(selectedSlot, emp.id);
              }}
            >
              Assign
              <span className="visually-hidden"> {emp.display_name}</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="bench-dock" aria-label="Free staff">
      {feedback && (
        <div className="sheet-feedback-pin">
          <RecordFeedback
            feedback={feedback}
            busy={busy}
            onReload={onReload}
            reloadLabel="Reload schedule"
          />
        </div>
      )}
      <div className="bench-dock-head">
        <h2
          ref={title}
          id="bench-title"
          tabIndex={-1}
          className="visually-hidden"
        >
          Free staff
        </h2>
        <div className="bench-head-row">
          <div className="bench-day-stepper">
            <button
              type="button"
              className="btn btn-sm"
              aria-disabled={!canPrevDay || undefined}
              aria-label="Previous day"
              title="Previous day"
              onClick={() => {
                if (canPrevDay) {
                  setDate(dates[dateIdx - 1]!);
                  setTargetSlotId("");
                }
              }}
            >
              ‹
            </button>
            <select
              aria-label="Choose day"
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                setTargetSlotId("");
              }}
            >
              {dates.map((d) => {
                const n = openCountByDate.get(d) ?? 0;
                return (
                  <option key={d} value={d}>
                    {dayTitle(d)}
                    {n > 0 ? ` · ${n} open` : ""}
                  </option>
                );
              })}
            </select>
            <button
              type="button"
              className="btn btn-sm"
              aria-disabled={!canNextDay || undefined}
              aria-label="Next day"
              title="Next day"
              onClick={() => {
                if (canNextDay) {
                  setDate(dates[dateIdx + 1]!);
                  setTargetSlotId("");
                }
              }}
            >
              ›
            </button>
          </div>
          <span
            className={`tag ${!ranked || availableCount > 0 ? "tag-ok" : "tag-warn"}`}
          >
            {ranked
              ? `${readyList.length} ready${cautionList.length > 0 ? ` · ${cautionList.length} caution` : ""}`
              : `${bench.length} free`}
          </span>
        </div>

        <div className="bench-head-controls">
          <div
            className="segmented"
            role="group"
            aria-label="Free staff filter"
          >
            {(
              [
                ["all", "All"],
                ["prn_pt", "PRN / PT"],
                ["night", "Night"],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                aria-pressed={filter === k}
                onClick={() => setFilter(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
          {openOnDay.length > 0 && !readOnly ? (
            <select
              className="bench-slot-select"
              aria-label="Target open shift"
              value={selectedSlot?.id ?? ""}
              title={
                selectedSlot ? positionTitleWithSlot(selectedSlot) : undefined
              }
              onChange={(e) => setTargetSlotId(e.target.value)}
            >
              {openOnDay.map((slot) => (
                <option
                  key={slot.id}
                  value={slot.id}
                  title={positionTitleWithSlot(slot)}
                >
                  {openShiftLabel(slot, extraNumbers.get(slot.id))}
                </option>
              ))}
            </select>
          ) : openOnDay.length === 0 && nextOpenDate && !readOnly ? (
            <button
              type="button"
              className="btn-link"
              onClick={() => {
                setDate(nextOpenDate);
                setTargetSlotId("");
              }}
            >
              Next open ({dayTitle(nextOpenDate)})
            </button>
          ) : null}
        </div>

        {openOnDay.length === 0 && lockedCount > 0 && !readOnly && (
          <p className="fine-print">
            {lockedCount === 1
              ? "1 open shift on this day is locked. Unlock it on the board to assign."
              : `${lockedCount} open shifts on this day are locked. Unlock one on the board to assign.`}
          </p>
        )}
        {readError && (
          <LoadError
            message={`Who can take this shift could not be checked. ${readError}`}
            disabled={disabled}
            retryLabel={outdated ? "Reload schedule" : undefined}
            onRetry={outdated ? onReload : reload}
          />
        )}
      </div>

      <div className="bench-dock-body">
        {bench.length === 0 ? (
          <p className="muted">
            No unscheduled staff match this filter on {dayTitle(date)}.
          </p>
        ) : ranked ? (
          <>
            {readyList.length > 0 && (
              <>
                <p className="bench-group-label">
                  Ready now ({readyList.length})
                </p>
                {readyList.map(renderBenchCard)}
              </>
            )}
            {cautionList.length > 0 && (
              <>
                <p className="bench-group-label">
                  Caution / trade-off ({cautionList.length})
                </p>
                {cautionList.map(renderBenchCard)}
              </>
            )}
            {uncheckedList.length > 0 && (
              <>
                <p className="bench-group-label">
                  Not checked ({uncheckedList.length})
                </p>
                {uncheckedList.map(renderBenchCard)}
              </>
            )}
            {blockedList.length > 0 && (
              <details className="as-fold">
                <summary>Away, PTO, or blocked ({blockedList.length})</summary>
                <div className="bench-blocked-list">
                  {blockedList.map(renderBenchCard)}
                </div>
              </details>
            )}
          </>
        ) : (
          bench.map(renderBenchCard)
        )}
      </div>
    </section>
  );
});
