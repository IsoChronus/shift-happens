import { appendToGroup } from "../lib/grouping";
import { Link } from "react-router";
import {
  isOpen,
  positionLabel,
  positionTitleWithSlot,
  boardShiftClock,
} from "../lib/board";
import { isWeekendOperationalDate } from "../lib/schedulingPolicy";
import { scheduleHref, type Assignment } from "../lib/schedules";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import { dayText } from "./words";

export interface MiniBoardPerson {
  readonly id: string;
  readonly name: string;
}

const CARDS_PER_CELL = 2;

function Cards({
  scheduleId,
  shifts,
  marked,
}: {
  scheduleId: string;
  shifts: readonly Assignment[];
  marked: ReadonlySet<string>;
}) {
  // The changed shift is never the one that doesn't fit.
  const shown = shifts
    .filter((shift) => marked.has(shift.id))
    .slice(0, CARDS_PER_CELL);
  for (const shift of shifts) {
    if (shown.length === CARDS_PER_CELL) break;
    if (!marked.has(shift.id)) shown.push(shift);
  }
  const hiddenShifts = shifts.filter(
    (shift) => !shown.some((visible) => visible.id === shift.id),
  );
  const more = hiddenShifts.length;
  const firstHidden = hiddenShifts[0];
  return (
    <div className="mini-cell">
      {shown.map((shift) => {
        const open = isOpen(shift);
        const changed = marked.has(shift.id);
        const code = positionLabel(shift);
        const clock = boardShiftClock(shift);
        const fullTitle = positionTitleWithSlot(shift);
        const href = `${scheduleHref(scheduleId)}&assignment=${encodeURIComponent(shift.id)}`;
        return (
          <Link
            key={shift.id}
            to={href}
            className={`tod-card mini-card-link ${open ? "is-open" : timeOfDayClass[timeOfDayOf(shift)]}${changed ? " is-marked" : ""}`}
            title={`Open ${fullTitle}, ${clock} on the schedule`}
          >
            <b>{code}</b>
            <span className="visually-hidden">
              {" "}
              ({fullTitle}, {clock}
              {changed ? ", the shift you changed" : ""})
            </span>
          </Link>
        );
      })}
      {more > 0 && firstHidden && (
        <Link
          className="mini-more-link"
          to={`${scheduleHref(scheduleId)}&assignment=${encodeURIComponent(firstHidden.id)}`}
          title={hiddenShifts
            .map((s) => `${positionTitleWithSlot(s)} ${boardShiftClock(s)}`)
            .join(" · ")}
          aria-label={`Open ${more} more ${more === 1 ? "shift" : "shifts"} on this day`}
        >
          +{more}
        </Link>
      )}
    </div>
  );
}

/** One week of the schedule around a changed shift: its open shifts and a few
 * people. `gap` marks an empty place, where a shift was before it was removed. */
export function MiniBoard({
  scheduleId,
  days,
  shifts,
  people,
  marked,
  gap,
}: {
  scheduleId: string;
  days: readonly string[];
  /** The shifts of these days, in the schedule's own order. */
  shifts: readonly Assignment[];
  people: readonly MiniBoardPerson[];
  marked: ReadonlySet<string>;
  gap: { readonly personId: string | null; readonly date: string } | null;
}) {
  const rows = new Map<string | null, Map<string, Assignment[]>>();
  rows.set(null, new Map());
  for (const person of people) rows.set(person.id, new Map());
  let open = 0;
  for (const shift of shifts) {
    const id = isOpen(shift) ? null : shift.assigned_employee_id;
    if (id === null) open++;
    const row = rows.get(id);
    if (row) appendToGroup(row, shift.schedule_date, shift);
  }
  const cell = (row: string | null, date: string) => {
    const onDay = rows.get(row)?.get(date) ?? [];
    const emptied = gap?.date === date && gap.personId === row;
    const classes = [
      isWeekendOperationalDate(date) ? "is-weekend" : "",
      emptied ? "is-gap" : "",
    ];
    return (
      <td key={date} className={classes.filter(Boolean).join(" ") || undefined}>
        {onDay.length > 0 && (
          <Cards scheduleId={scheduleId} shifts={onDay} marked={marked} />
        )}
        {emptied && <span className="visually-hidden">The shift was here</span>}
      </td>
    );
  };
  return (
    <table className="mini-board">
      <caption className="visually-hidden">
        {dayText(days[0]!)} to {dayText(days.at(-1)!)}, the shifts around this
        change
      </caption>
      <thead>
        <tr>
          <td className="mini-names" />
          {days.map((date, idx) => {
            const [weekday, month, day] = dayText(date).split(" ");
            const showMonth =
              idx === 0 || date.slice(5, 7) !== days[idx - 1]!.slice(5, 7);
            return (
              <th key={date} scope="col" aria-label={dayText(date)}>
                {weekday}{" "}
                {showMonth && month && (
                  <span className="mini-month">{month} </span>
                )}
                <b>{day}</b>
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        <tr className="mini-open">
          <th scope="row">
            Open shifts <span className="mini-count">{open}</span>
          </th>
          {days.map((date) => cell(null, date))}
        </tr>
        {people.map((person) => (
          <tr key={person.id}>
            <th scope="row">{person.name}</th>
            {days.map((date) => cell(person.id, date))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
