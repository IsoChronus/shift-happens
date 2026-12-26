import { Link } from "react-router";
import { memo, useEffect, useMemo } from "react";
import { useAnnouncement } from "../lib/announce";
import { onAppEvent } from "../lib/appEvents";
import { useCommandQuery } from "../hooks/useCommandQuery";
import {
  boardShiftClock,
  positionTitleWithSlot,
  positionWithSlot,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { displayShiftInterval } from "../lib/localDateTime";
import { scheduleHref, type Assignment, type Schedule } from "../lib/schedules";
import { totalPaidMinutes } from "../lib/schedulingPolicy";
import {
  affectedAssignments,
  validateSchedule,
  validationCodeLabel,
  type Finding,
} from "../lib/validation";
import { CopyButton } from "../components/CopyPath";
import { LoadError } from "../RecordControls";
import { ScheduleStatusTag } from "../schedule/PlanTags";
import { dayText } from "./sentences";

function statusLabel(f: Finding) {
  switch (f.code) {
    case "approved_pto_conflict":
      return "Approved time off";
    case "requested_pto_overlap":
      return "Requested time off";
    case "overtime_week_exceeded":
      return "Overtime";
    default:
      return validationCodeLabel(f.code);
  }
}

/** Every shift they have in the schedule, with what the rules say about it. */
export const EmployeeShifts = memo(function EmployeeShifts({
  schedule,
  shifts,
  minutes: dashboardMinutes,
  savingDays,
}: {
  schedule: Schedule;
  shifts: readonly Assignment[];
  minutes: number | null;
  savingDays: boolean;
}) {
  // The sheet already has every shift at this revision, even when the
  // dashboard totals are unavailable during a refresh.
  const minutes = useMemo(
    () => dashboardMinutes ?? totalPaidMinutes(shifts),
    [dashboardMinutes, shifts],
  );
  const validation = useCommandQuery(
    savingDays ? null : schedule.id + ":" + schedule.revision,
    () => validateSchedule(schedule.id),
  );
  // Saving a profile while switching employees can change eligibility
  // without changing either the route or the schedule revision.
  const reload = validation.reload;
  useEffect(() => {
    if (savingDays) return;
    return onAppEvent("data-changed", ({ keepFindings }) => {
      if (!keepFindings(schedule.id)) reload();
    });
  }, [reload, savingDays, schedule.id]);
  const status = savingDays
    ? "Shift rules will be checked after the restrictions are saved."
    : validation.loading
      ? "Checking shift rules…"
      : null;
  useAnnouncement(status);
  const checked = validation.currentData;
  const tagsByShift = useMemo(() => {
    const tags = new Map<string, Finding[]>();
    if (!checked) return tags;
    const employeeId = shifts[0]?.assigned_employee_id;
    for (const shift of shifts) tags.set(shift.id, []);
    for (const finding of checked.findings) {
      for (const id of affectedAssignments(finding))
        tags.get(id)?.push(finding);
      // Overtime and personal maximums belong to a pay period, so their
      // findings have no assignment ID. Show each on its contributing shifts.
      if (
        finding.employee_id !== employeeId ||
        (finding.code !== "overtime_week_exceeded" &&
          finding.code !== "maximum_paid_minutes_exceeded")
      )
        continue;
      const { period_start: start, period_end_exclusive: end } =
        finding.context;
      if (typeof start !== "string" || typeof end !== "string") continue;
      for (const shift of shifts)
        if (shift.schedule_date >= start && shift.schedule_date < end)
          tags.get(shift.id)?.push(finding);
    }
    return tags;
  }, [checked, shifts]);
  const handout = useMemo(
    () =>
      [
        `${schedule.name} (${formatHours(minutes)} scheduled)`,
        ...shifts.map(
          (a) => `${displayShiftInterval(a, true)}, ${positionWithSlot(a)}`,
        ),
      ].join("\n"),
    [schedule.name, minutes, shifts],
  );

  return (
    <section>
      <header>
        <h3>{schedule.name}</h3>
        <ScheduleStatusTag schedule={schedule} />
        <strong>{formatHours(minutes)} scheduled</strong>
        <span>
          <CopyButton
            text={handout}
            label="Copy personal schedule"
            copied="Copied ✓"
          />
        </span>
      </header>
      {validation.error && (
        <LoadError message={validation.error} onRetry={validation.reload} />
      )}
      {status && <p>{status}</p>}
      {checked && (!checked.complete || checked.truncated) && (
        <p className="notice notice-warn">Some rule results are unavailable.</p>
      )}
      <ul className="employee-shifts">
        {shifts.map((a) => {
          const to = `${scheduleHref(schedule.id)}&assignment=${encodeURIComponent(a.id)}`;
          const tags = tagsByShift.get(a.id) ?? [];
          return (
            <li key={a.id}>
              <Link
                to={to}
                className="emp-shift-link"
                title={positionTitleWithSlot(a)}
              >
                <span className="emp-shift-date">
                  {dayText(a.schedule_date)}
                </span>
                <span className="emp-shift-clock">{boardShiftClock(a)}</span>
                <span className="emp-shift-role">{positionWithSlot(a)}</span>
                <span className="emp-shift-tags">
                  {tags.map((f) => (
                    <span
                      key={f.id}
                      className={`tag ${f.severity === "error" ? "tag-danger" : "tag-warn"}`}
                      title={f.message}
                    >
                      {statusLabel(f)}
                    </span>
                  ))}
                  {a.locked && <span className="tag">Locked</span>}
                  <span className="emp-shift-arrow" aria-hidden="true">
                    ›
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
});
