import { memo } from "react";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useRovingButtons } from "../hooks/useRovingButtons";
import { formatHours } from "../lib/duration";
import type { Employee } from "../lib/employees";
import { isActive } from "../lib/records";
import type { StaffMinimum } from "../lib/schedulingPolicy";
import {
  TIMES_OF_DAY,
  timeOfDayClass,
  timeOfDayCode,
  timeOfDayCodeTitle,
  worksField,
} from "../lib/timeOfDay";
import { typeAndMinimum } from "./sentences";

/**
 * Everyone, one button per person. Tab reaches the list once and the arrow
 * keys move through it, so the open sheet is one Tab away.
 */
export function PeopleList({
  people,
  label,
  selectedId,
  minimums,
  span,
  minutes,
  disabled,
  onChoose,
}: {
  people: readonly Employee[];
  label: (id: string, display: string) => string;
  selectedId: string | null;
  minimums: ReadonlyMap<string, StaffMinimum> | null;
  /** The schedule's dates, for the hours column. */
  span: string;
  /** Paid minutes by person in the schedule. Null while they are not known. */
  minutes: Readonly<Record<string, number>> | null;
  disabled: boolean;
  /** Must be stable, so moving through the list draws two rows. */
  onChoose: (person: Employee) => void;
}) {
  const list = useRovingButtons<HTMLUListElement>("vertical", {
    revealSelection: true,
  });

  return (
    <div className="people-table">
      <div className="people-columns" aria-hidden="true">
        <span>Name</span>
        <span>Can work</span>
        <span title={span ? `Scheduled hours (${span})` : undefined}>
          Hours{span ? ` · ${span}` : ""}
        </span>
      </div>
      <ul {...list} aria-label="People">
        {people.map((person) => {
          const minimum = minimums?.get(person.id);
          // A single edit recalculates the minimums. Only the affected rows
          // need to render when the amounts actually change.
          const hours = minimum?.hours && minimum.periods ? minimum : null;
          return (
            <Row
              key={person.id}
              person={person}
              name={label(person.id, person.display_name)}
              selected={person.id === selectedId}
              shortfall={hours?.shortfall ?? 0}
              target={hours?.target ?? null}
              minutes={minutes ? (minutes[person.id] ?? 0) : null}
              disabled={disabled}
              onChoose={onChoose}
            />
          );
        })}
      </ul>
    </div>
  );
}

const Row = memo(function Row({
  person,
  name,
  selected,
  shortfall,
  target,
  minutes,
  disabled,
  onChoose,
}: {
  person: Employee;
  name: string;
  selected: boolean;
  shortfall: number;
  target: number | null;
  minutes: number | null;
  disabled: boolean;
  onChoose: (person: Employee) => void;
}) {
  const can = TIMES_OF_DAY.filter((time) => person[worksField[time]]).map(
    (time) => timeOfDayCodeTitle[time].toLowerCase(),
  );
  return (
    <li>
      <button
        type="button"
        className="people-row"
        data-employee={person.id}
        aria-current={selected || undefined}
        tabIndex={-1}
        disabled={disabled}
        onClick={() => onChoose(person)}
      >
        <span className="people-name">
          <b>{name}</b>
          <small>
            {typeAndMinimum(person)}
            <RecordStatusTag record={person} />
          </small>
        </span>
        <span className="people-can">
          <span className="visually-hidden">
            {can.length
              ? `Can work ${can.join(", ")}`
              : "No shift types enabled"}
            {person.can_work_ortho_or ? ". Trained for ORTHO & OR" : ""}
          </span>
          {can.length === 0 && !person.can_work_ortho_or ? (
            <span className="people-can-none" aria-hidden="true">
              ·
            </span>
          ) : (
            <>
              {TIMES_OF_DAY.filter((time) => person[worksField[time]]).map(
                (time) => (
                  <i
                    key={time}
                    aria-hidden="true"
                    title={timeOfDayCodeTitle[time]}
                    className={timeOfDayClass[time]}
                  >
                    {timeOfDayCode[time]}
                  </i>
                ),
              )}
              {person.can_work_ortho_or && (
                <i aria-hidden="true" className="is-or" title="ORTHO & OR">
                  OR
                </i>
              )}
            </>
          )}
        </span>
        <span className="people-hours">
          {minutes !== null && (minutes > 0 || isActive(person)) && (
            <Hours shortfall={shortfall} target={target} minutes={minutes} />
          )}
        </span>
      </button>
    </li>
  );
});

function Hours({
  shortfall,
  target,
  minutes,
}: {
  shortfall: number;
  target: number | null;
  minutes: number;
}) {
  return (
    <>
      <b>{formatHours(minutes)}</b>
      {shortfall > 0 ? (
        <>
          <br />
          <b className="is-short">{formatHours(shortfall)} short</b>
        </>
      ) : target !== null ? (
        <>
          <br />
          of {formatHours(target)}
        </>
      ) : null}
    </>
  );
}
