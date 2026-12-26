import { useMemo, useState } from "react";
import { positionTitleWithSlot, positionWithSlot } from "../lib/board";
import { formatHours } from "../lib/duration";
import { employmentLabels } from "../lib/employees";
import { displayLocalDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import type { scheduleHours } from "../lib/schedulingPolicy";
import { periodLabelWithYear } from "../year/yearPlan";
import { ReviewDialog } from "./ReviewDialog";

interface HoursBalanceProps {
  hours: ReturnType<typeof scheduleHours>;
  scheduleStart: string;
  onSelectShift: (assignment: Assignment, candidateEmployeeId?: string) => void;
}

/** Pairs the people with overtime with people who still have hours to give. */
function useHoursBalance(
  { hours, scheduleStart }: Omit<HoursBalanceProps, "onSelectShift">,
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
      otDriverCount: allOtDrivers.length,
      allOtDrivers,
      slackStaff,
    };
  }, [hours, scheduleStart, selectedDriverId]);
}

function HoursBalance({
  hours,
  scheduleStart,
  readOnly,
  onSelectShift,
}: HoursBalanceProps & { readOnly: boolean }) {
  const [showAllOt, setShowAllOt] = useState(false);
  const [showAllSlack, setShowAllSlack] = useState(false);
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);
  const analysis = useHoursBalance({ hours, scheduleStart }, selectedDriverId);
  const { selectedDriver } = analysis;
  const lockedDriver = !readOnly && Boolean(selectedDriver?.latestShift.locked);
  const handoff =
    readOnly || selectedDriver?.latestShift.locked ? null : selectedDriver;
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
          <p className="fine-print" style={{ marginBottom: 6 }}>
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
                return (
                  <div
                    className={`ws-hours-card${isSelected ? " is-selected" : ""}`}
                    key={d.employeeId}
                  >
                    <button
                      type="button"
                      className="ws-hours-pick"
                      title={positionTitleWithSlot(d.latestShift)}
                      aria-pressed={isSelected}
                      onClick={() => setSelectedDriverId(d.employeeId)}
                    >
                      <strong>{d.name}</strong>
                      <div className="fine-print">
                        +{formatHours(d.otMinutes)} OT ·{" "}
                        {positionWithSlot(d.latestShift)} (
                        {displayLocalDate(d.latestShift.schedule_date)})
                        {d.latestShift.locked ? " · Locked" : ""}
                      </div>
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => onSelectShift(d.latestShift)}
                    >
                      {readOnly
                        ? "View shift"
                        : d.latestShift.locked
                          ? "View locked shift"
                          : "Rebalance →"}
                    </button>
                  </div>
                );
              })
            )}
          </div>
          {analysis.allOtDrivers.length > 6 && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              style={{ marginTop: 6 }}
              onClick={() => setShowAllOt((v) => !v)}
            >
              {showAllOt
                ? "Show fewer"
                : `Show all ${analysis.allOtDrivers.length}`}
            </button>
          )}
        </section>
        <section>
          <p className="fine-print" style={{ marginBottom: 6 }}>
            <strong>
              Straight time left for {analysis.weekLabel} (
              {analysis.slackStaff.length})
            </strong>
            {handoff && (
              <> · click to preview taking {handoff.name}&rsquo;s shift</>
            )}
          </p>
          {lockedDriver && selectedDriver && (
            <p className="notice notice-info" style={{ marginBottom: 8 }}>
              {selectedDriver.name}&rsquo;s overtime shift is locked. Open it to
              unlock before handing it off.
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
                  <div className="cluster" style={{ gap: 6, flexShrink: 0 }}>
                    <span className="tag tag-ok">
                      +{formatHours(s.slackMinutes)} slack
                    </span>
                    {handoff && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        title={`Preview ${s.name} taking ${handoff.name}'s ${positionTitleWithSlot(handoff.latestShift)} shift`}
                        onClick={() =>
                          onSelectShift(handoff.latestShift, s.employeeId)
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
              className="btn btn-sm btn-quiet"
              style={{ marginTop: 6 }}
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
