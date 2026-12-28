import { groupBy } from "../lib/grouping";
import { memo, useMemo, useState, type KeyboardEvent } from "react";
import { Link } from "react-router";
import {
  entryDatesInWindow,
  entryHoursOnDate,
} from "../availability/intervalPreview";
import {
  availabilityLabels,
  ptoLabels,
  type AvailabilityEntry,
  type PtoEntry,
} from "../lib/availabilityPto";
import {
  positionDescriptionWithSlot,
  positionLabel,
  boardShiftClock,
} from "../lib/board";
import {
  shortMonths,
  shortWeekdays,
  sundayFirst,
  weekdayOffset,
} from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import { parseLocalDate } from "../lib/localDate";
import { scheduleDays } from "../lib/periods";
import { scheduleHref, type Assignment, type Schedule } from "../lib/schedules";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import { dayText } from "./sentences";

interface TimeOff {
  availability: readonly AvailabilityEntry[];
  pto: readonly PtoEntry[];
}

/** Everything that keeps them away on one date, the firmest first. An entry
 * for part of the day never hides one for the whole day. */
function awayByDate(dates: readonly string[], { availability, pto }: TimeOff) {
  const datesFor = entryDatesInWindow(dates);
  const byDate = new Map<string, { hatch: string; labels: Set<string> }>();
  function add(
    entry: AvailabilityEntry | PtoEntry,
    label: string,
    hatch: string,
  ) {
    for (const date of datesFor(entry)) {
      const day = byDate.get(date) ?? { hatch: "", labels: new Set<string>() };
      if (entry.is_full_day && !day.hatch) day.hatch = hatch;
      day.labels.add(
        entry.is_full_day ? label : `${label} ${entryHoursOnDate(entry, date)}`,
      );
      byDate.set(date, day);
    }
  }
  for (const entry of pto)
    if (entry.status === "approved")
      add(entry, `${ptoLabels.approved} time off`, "hatch-off");
  for (const entry of availability)
    if (entry.entry_type === "unavailable" || entry.entry_type === "hard_block")
      add(entry, availabilityLabels[entry.entry_type], "hatch-off");
  for (const entry of pto)
    if (entry.status === "requested")
      add(entry, `${ptoLabels.requested} time off`, "hatch-asked");
  return byDate;
}

/** One small box for each day of the schedule. A shift opens on the board. */
export const ScheduleStrip = memo(function ScheduleStrip({
  schedule,
  shifts,
  timeOff,
  workweekStart = "sunday",
}: {
  schedule: Schedule;
  /** Null while the shifts are not known. */
  shifts: readonly Assignment[] | null;
  timeOff: TimeOff | null;
  workweekStart?: Weekday;
}) {
  const days = useMemo(() => {
    const byDate = groupBy(shifts ?? [], (shift) => shift.schedule_date);
    const dates = scheduleDays(schedule.start_date, schedule.end_date);
    const away = timeOff && awayByDate(dates, timeOff);
    return dates.map((date) => ({
      date,
      shifts: byDate.get(date) ?? [],
      away: away?.get(date),
    }));
  }, [schedule, shifts, timeOff]);
  const [current, setCurrent] = useState<string | null>(null);
  const spansYears =
    schedule.start_date.slice(0, 4) !== schedule.end_date.slice(0, 4);
  const links = days.flatMap((day) => day.shifts.map((shift) => shift.id));
  // One stop for Tab. The arrow keys go from shift to shift.
  const stop = current && links.includes(current) ? current : links[0];

  function onKeyDown(event: KeyboardEvent<HTMLOListElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const rows = [...event.currentTarget.querySelectorAll("a")];
    const at = rows.findIndex((link) => link === document.activeElement);
    const next =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? at + 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? at - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? rows.length - 1
              : null;
    if (at < 0 || next === null) return;
    event.preventDefault();
    rows[next]?.focus();
  }

  const startIdx = sundayFirst.indexOf(workweekStart);
  const orderedWeekdays = useMemo(
    () => [
      ...shortWeekdays.slice(startIdx),
      ...shortWeekdays.slice(0, startIdx),
    ],
    [startIdx],
  );
  const firstParsed = days[0] ? parseLocalDate(days[0].date) : null;
  const leadingBlanks = firstParsed?.ok
    ? weekdayOffset(firstParsed.value, workweekStart)
    : 0;

  return (
    <div className="person-days-wrap">
      <div className="person-days-head" aria-hidden="true">
        {orderedWeekdays.map((wd) => (
          <span key={wd}>{wd}</span>
        ))}
      </div>
      <ol
        className="person-days"
        aria-label="Each day of the schedule"
        onKeyDown={onKeyDown}
      >
        {Array.from({ length: leadingBlanks }, (_, idx) => (
          <li
            key={`pad-${idx}`}
            className="person-day-pad"
            aria-hidden="true"
          />
        ))}
        {days.map(({ date, shifts: worked, away }, idx) => {
          const first = worked[0];
          const dayNum = Number(date.slice(8));
          const monthIdx = Number(date.slice(5, 7)) - 1;
          const prevMonth = idx > 0 ? days[idx - 1]!.date.slice(0, 7) : null;
          const isMonthBoundary = idx === 0 || date.slice(0, 7) !== prevMonth;
          const showYear =
            isMonthBoundary && (monthIdx === 0 || (idx === 0 && spansYears));
          const hasPartialAway = Boolean(
            away && !away.hatch && away.labels.size > 0,
          );
          const hasAwayConflict = Boolean(
            first && away && away.labels.size > 0,
          );
          const words = [
            dayText(date),
            ...worked.map(
              (shift) =>
                `${positionDescriptionWithSlot(shift)} ${boardShiftClock(shift)}`,
            ),
            ...(away?.labels ?? []),
            ...(hasAwayConflict ? ["overlaps time off"] : []),
            ...(first || away || !shifts ? [] : ["no shift"]),
          ].join(", ");
          const number = (
            <span
              className={`person-day-number${isMonthBoundary ? " is-month-start" : ""}`}
              aria-hidden="true"
            >
              {showYear
                ? `${shortMonths[monthIdx] ?? ""} ${dayNum} '${date.slice(2, 4)}`
                : isMonthBoundary
                  ? `${shortMonths[monthIdx] ?? ""} ${dayNum}`
                  : dayNum}
            </span>
          );
          return (
            <li key={date}>
              {worked.length === 1 && first ? (
                <Link
                  to={`${scheduleHref(schedule.id)}&assignment=${encodeURIComponent(first.id)}`}
                  className={`person-day is-worked ${timeOfDayClass[timeOfDayOf(first)]}${hasAwayConflict ? " is-away-conflict" : ""}`}
                  title={words}
                  aria-label={words}
                  tabIndex={first.id === stop ? 0 : -1}
                  onFocus={() => setCurrent(first.id)}
                >
                  {number}
                  <b>{positionLabel(first)}</b>
                </Link>
              ) : worked.length > 1 ? (
                <div
                  className={`person-day is-multi-worked${hasAwayConflict ? " is-away-conflict" : ""}`}
                  title={words}
                >
                  {number}
                  <div className="person-day-multi">
                    {worked.map((shift) => {
                      const shiftWords = `${dayText(date)}, ${positionDescriptionWithSlot(shift)} ${boardShiftClock(shift)}${hasAwayConflict ? ", overlaps time off" : ""}`;
                      return (
                        <Link
                          key={shift.id}
                          to={`${scheduleHref(schedule.id)}&assignment=${encodeURIComponent(shift.id)}`}
                          className={`person-day-chip ${timeOfDayClass[timeOfDayOf(shift)]}`}
                          title={shiftWords}
                          aria-label={shiftWords}
                          tabIndex={shift.id === stop ? 0 : -1}
                          onFocus={() => setCurrent(shift.id)}
                        >
                          {positionLabel(shift)}
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <span
                  className={`person-day${away?.hatch ? ` ${away.hatch}` : hasPartialAway ? " is-partial-off" : ""}`}
                  title={words}
                >
                  {number}
                  {hasPartialAway && (
                    <span className="person-day-partial-dot" aria-hidden="true">
                      Part off
                    </span>
                  )}
                  <span className="visually-hidden">{words}</span>
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <p className="person-legend">
        <span>
          <i className={timeOfDayClass.day} aria-hidden="true" />
          Day
        </span>
        <span>
          <i className={timeOfDayClass.evening} aria-hidden="true" />
          Evening
        </span>
        <span>
          <i className={timeOfDayClass.night} aria-hidden="true" />
          Night
        </span>
        <span>
          <i className="hatch-off" aria-hidden="true" />
          Time off / unavailable
        </span>
        <span>
          <i className="is-against" aria-hidden="true" />
          Overlaps time off
        </span>
      </p>
    </div>
  );
});
