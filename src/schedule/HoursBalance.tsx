import { useMemo, useState } from "react";
import {
  assignmentsInRange,
  boardShiftClock,
  positionTitleWithSlot,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { employmentLabels } from "../lib/employees";
import { displayLocalDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import type { scheduleHours } from "../lib/schedulingPolicy";
import { periodLabelWithYear } from "../year/yearPlan";
import { ReviewDialog } from "./ReviewDialog";

interface HoursBalanceProps {
  hours: ReturnType<typeof scheduleHours>;
  roster: AssignmentIndex;
  scheduleStart: string;
  onSelectShift: (assignment: Assignment, candidateEmployeeId?: string) => void;
}

/** Pairs the people with overtime with people who still have hours to give. */
function useHoursBalance(
  { hours, roster, scheduleStart }: Omit<HoursBalanceProps, "onSelectShift">,
  selectedDriverId: string | null,
) {
  return useMemo(() => {
    const { people, totalOtMinutes, workweekOf } = hours;
    let totalSlackMinutes = 0;
    const allOtDrivers: {
      employeeId: string;
      name: string;
      otMinutes: number;
      latestShift: Assignment;
    }[] = [];
    const slackStaff: {
      employeeId: string;
      name: string;
      employment: string;
      slackMinutes: number;
      scheduledMinutes: number;
      capMinutes: number;
    }[] = [];

    for (const row of people) {
      if (row.overtimeShift) {
        allOtDrivers.push({
          latestShift: row.overtimeShift,
          employeeId: row.employeeId,
          name: row.displayName,
          otMinutes: row.overtimeMinutes,
        });
      }
    }
    allOtDrivers.sort((a, b) => b.otMinutes - a.otMinutes);
    const selectedDriver =
      allOtDrivers.find((d) => d.employeeId === selectedDriverId) ??
      allOtDrivers[0] ??
      null;
    const date = selectedDriver?.latestShift.schedule_date ?? scheduleStart;
    const week = workweekOf(date);
    const weekLabel = week
      ? periodLabelWithYear({ start: week.start, end: week.endInclusive })
      : displayLocalDate(date);
    const driverWeekShifts = selectedDriver
      ? week
        ? assignmentsInRange(
            roster.byPerson.get(selectedDriver.employeeId) ?? [],
            week.start,
            week.endInclusive,
          )
        : [selectedDriver.latestShift]
      : [];
    for (const row of people) {
      if (!row.employmentType || row.employeeId === selectedDriver?.employeeId)
        continue;
      const room = row.roomOn(date);
      if (!room || !room.remaining) continue;
      totalSlackMinutes += room.remaining;
      slackStaff.push({
        employeeId: row.employeeId,
        name: row.displayName,
        employment: employmentLabels[row.employmentType],
        slackMinutes: room.remaining,
        scheduledMinutes: room.scheduled,
        capMinutes: room.scheduled + room.remaining,
      });
    }
    slackStaff.sort((a, b) => b.slackMinutes - a.slackMinutes);
    return {
      totalOtMinutes,
      totalSlackMinutes,
      date,
      weekLabel,
      selectedDriver,
      driverWeekShifts,
      otDriverCount: allOtDrivers.length,
      allOtDrivers,
      slackStaff,
    };
  }, [hours, roster, scheduleStart, selectedDriverId]);
}

function HoursBalance({
  hours,
  roster,
  scheduleStart,
  readOnly,
  onSelectShift,
}: HoursBalanceProps & { readOnly: boolean }) {
  const [showAllOt, setShowAllOt] = useState(false);
  const [showAllSlack, setShowAllSlack] = useState(false);
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);
  const [pickedShiftId, setPickedShiftId] = useState<string | null>(null);
  const analysis = useHoursBalance(
    { hours, roster, scheduleStart },
    selectedDriverId,
  );
  const { selectedDriver, driverWeekShifts } = analysis;
  const activeShift =
    driverWeekShifts.find((s) => s.id === pickedShiftId) ??
    selectedDriver?.latestShift ??
    null;
  const lockedDriver = !readOnly && Boolean(activeShift?.locked);
  const handoff =
    readOnly || !selectedDriver || !activeShift || activeShift.locked
      ? null
      : { driver: selectedDriver, shift: activeShift };
  const visibleOt = showAllOt
    ? analysis.allOtDrivers
    : analysis.allOtDrivers.slice(0, 6);
  const visibleSlack = showAllSlack
    ? analysis.slackStaff
    : analysis.slackStaff.slice(0, 6);
  return (
    <>
      <div className="cluster">
        <span
          className={`tag ${analysis.totalOtMinutes > 0 ? "tag-warn" : "tag-ok"}`}
        >
          {analysis.totalOtMinutes > 0
            ? `${formatHours(analysis.totalOtMinutes)} OT across schedule`
            : "0h OT across schedule"}
        </span>
        <span className="tag tag-info">
          {formatHours(analysis.totalSlackMinutes)} straight time left (
          {analysis.weekLabel})
        </span>
      </div>
      <div className="ws-hours-cols">
        <section>
          <p className="fine-print ws-hours-heading">
            <strong>Overtime drivers ({analysis.otDriverCount})</strong>
          </p>
          <div className="ws-hours-list">
            {analysis.otDriverCount === 0 ? (
              <p className="muted">
                No staff are over the weekly overtime threshold.
              </p>
            ) : (
              visibleOt.map((d) => {
                const isSelected = selectedDriver?.employeeId === d.employeeId;
                const shiftForCard = isSelected
                  ? (activeShift ?? d.latestShift)
                  : d.latestShift;
                return (
                  <div
                    className={`ws-hours-card-wrap${isSelected ? " is-selected" : ""}`}
                    key={d.employeeId}
                  >
                    <div className="ws-hours-card">
                      <button
                        type="button"
                        className="ws-hours-pick"
                        title={positionTitleWithSlot(shiftForCard)}
                        aria-pressed={isSelected}
                        onClick={() => {
                          setSelectedDriverId(d.employeeId);
                          setPickedShiftId(null);
                        }}
                      >
                        <strong>{d.name}</strong>
                        <div className="fine-print">
                          +{formatHours(d.otMinutes)} OT ·{" "}
                          {positionWithSlot(shiftForCard)} (
                          {displayLocalDate(shiftForCard.schedule_date)})
                          {shiftForCard.locked ? " · Locked" : ""}
                        </div>
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm${isSelected && !readOnly && !shiftForCard.locked ? " btn-primary" : ""}`}
                        onClick={() => onSelectShift(shiftForCard)}
                      >
                        {readOnly
                          ? "View shift"
                          : shiftForCard.locked
                            ? "View locked"
                            : "Rebalance →"}
                      </button>
                    </div>
                    {isSelected && driverWeekShifts.length > 1 && (
                      <div
                        className="ws-hours-shifts"
                        role="group"
                        aria-label={`${d.name}’s shifts in ${analysis.weekLabel}`}
                      >
                        {driverWeekShifts.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            className={`ws-hours-shift-pill${activeShift?.id === s.id ? " is-active" : ""}`}
                            aria-pressed={activeShift?.id === s.id}
                            title={positionTitleWithSlot(s)}
                            onClick={() => setPickedShiftId(s.id)}
                          >
                            {displayLocalDate(s.schedule_date)} ·{" "}
                            {positionWithSlot(s)} {boardShiftClock(s)}
                            {s.locked ? " (Locked)" : ""}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
          {analysis.allOtDrivers.length > 6 && (
            <button
              type="button"
              className="btn btn-sm btn-quiet ws-hours-more"
              onClick={() => setShowAllOt((v) => !v)}
            >
              {showAllOt
                ? "Show fewer"
                : `Show all ${analysis.allOtDrivers.length}`}
            </button>
          )}
        </section>
        <section>
          <div className="ws-hours-heading">
            <p className="fine-print" style={{ margin: 0 }}>
              <strong>
                Straight time left · {analysis.weekLabel} (
                {analysis.slackStaff.length})
              </strong>
            </p>
            {handoff && (
              <p className="fine-print" style={{ margin: "2px 0 0" }}>
                Preview taking {handoff.driver.name}&rsquo;s{" "}
                {positionWithSlot(handoff.shift)} (
                {displayLocalDate(handoff.shift.schedule_date)})
              </p>
            )}
          </div>
          {lockedDriver && selectedDriver && (
            <p className="notice notice-info ws-hours-notice">
              This shift is locked. Pick another unlocked shift from{" "}
              {selectedDriver.name}&rsquo;s week or unlock it on the board.
            </p>
          )}
          <div className="ws-hours-list">
            {analysis.slackStaff.length === 0 ? (
              <p className="muted">
                No additional straight time found for this workweek.
              </p>
            ) : (
              visibleSlack.map((s) => (
                <div className="ws-hours-card" key={s.employeeId}>
                  <div>
                    <strong>{s.name}</strong>{" "}
                    <span className="fine-print">({s.employment})</span>
                    <div className="fine-print">
                      {formatHours(s.scheduledMinutes)} /{" "}
                      {formatHours(s.capMinutes)}
                    </div>
                  </div>
                  <div className="ws-hours-slack-actions">
                    <span className="tag tag-ok">
                      +{formatHours(s.slackMinutes)} slack
                    </span>
                    {handoff && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        title={`Preview ${s.name} taking ${handoff.driver.name}'s ${positionTitleWithSlot(handoff.shift)} shift`}
                        onClick={() =>
                          onSelectShift(handoff.shift, s.employeeId)
                        }
                      >
                        Try handoff →
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
          {analysis.slackStaff.length > 6 && (
            <button
              type="button"
              className="btn btn-sm btn-quiet ws-hours-more"
              onClick={() => setShowAllSlack((v) => !v)}
            >
              {showAllSlack
                ? "Show fewer"
                : `Show all ${analysis.slackStaff.length}`}
            </button>
          )}
        </section>
      </div>
      {handoff && analysis.slackStaff.length > 0 && (
        <p className="fine-print">
          Select Try handoff to check rest, scheduling rules, and the effect on
          the board before saving.
        </p>
      )}
    </>
  );
}

export function HoursBalanceDialog({
  onClose,
  readOnly,
  onSelectShift,
  ...props
}: HoursBalanceProps & { readOnly: boolean; onClose: () => void }) {
  return (
    <ReviewDialog title="Overtime and hours balance" onClose={onClose}>
      <HoursBalance
        readOnly={readOnly}
        {...props}
        onSelectShift={(shift, candidateEmployeeId) => {
          onClose();
          onSelectShift(shift, candidateEmployeeId);
        }}
      />
    </ReviewDialog>
  );
}
