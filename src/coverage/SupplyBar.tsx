import { memo, useMemo, type ReactNode } from "react";
import { Link } from "react-router";
import { LoadError } from "../RecordControls";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours } from "../lib/duration";
import { listEmployees, type Employee } from "../lib/employees";
import { minimumsTotal } from "./weeklyNeeds";

/** A weekly upper bound before availability and assignment rules.
 * Two-week maxima contribute their weekly average. */
function straightTimeCapacityMinutes(
  staff: readonly Employee[],
  threshold: number,
) {
  let total = 0;
  for (const person of staff) {
    const maximum = person.maximum_paid_minutes;
    const weeks = person.maximum_period === "two_week" ? 2 : 1;
    total +=
      maximum === null ? threshold : Math.min(threshold, maximum / weeks);
  }
  return total;
}

/**
 * The hours in the week's shifts beside the hours the staff's weekly minimums
 * add up to, plus straight-time bench capacity.
 */
export const SupplyBar = memo(function SupplyBar({
  overtimeThreshold,
  minutes,
  shifts,
  complete,
  version,
}: {
  overtimeThreshold: number | null;
  minutes: number;
  shifts: number;
  complete: boolean;
  version: number;
}) {
  const staff = useCommandQuery(String(version), () =>
    listEmployees("active", null, "", { omit_notes: true }),
  );
  const people = staff.currentData;
  const minimums = useMemo(() => people && minimumsTotal(people), [people]);
  const capacity = useMemo(
    () =>
      people && overtimeThreshold !== null
        ? straightTimeCapacityMinutes(people, overtimeThreshold)
        : null,
    [people, overtimeThreshold],
  );
  if (staff.error)
    return (
      <LoadError
        message={`The staff's weekly minimums couldn't be loaded. ${staff.error}`}
        onRetry={staff.reload}
      />
    );
  const known = complete && minimums !== null;
  const noActiveStaff = people !== null && people.length === 0;
  const needed = minimums?.minutes ?? 0;
  const spare = minutes - needed;
  const overCapacity =
    !noActiveStaff && capacity !== null && minutes > capacity;
  const scale = Math.max(minutes, needed, capacity ?? 0, 1);
  const uncounted = minimums?.countedInShifts ?? 0;
  return (
    <section
      className={`wn-supply${known && (spare < 0 || overCapacity) ? " is-short" : ""}`}
      aria-label="Hours in the week"
    >
      <p className="wn-supply-amount">
        <b>{complete ? formatHours(minutes) : "–"}</b> in {shifts}{" "}
        {shifts === 1 ? "shift" : "shifts"}
      </p>
      <div className="wn-meter" aria-hidden="true">
        {known && (
          <>
            <span
              className="wn-meter-fill"
              style={{ width: `${(minutes / scale) * 100}%` }}
            />
            {spare < 0 && <span className="wn-meter-gap" />}
            {spare > 0 && needed > 0 && (
              <span
                className="wn-meter-mark"
                style={{ left: `${(needed / scale) * 100}%` }}
                title="Staff weekly minimums"
              />
            )}
            {capacity !== null && capacity > 0 && (
              <span
                className="wn-meter-cap"
                style={{ left: `${Math.min(100, (capacity / scale) * 100)}%` }}
                title="Straight-time capacity"
              />
            )}
          </>
        )}
      </div>
      <p className="wn-supply-amount">
        <b>{minimums ? formatHours(needed) : "–"}</b> min
        {capacity !== null && !noActiveStaff && (
          <>
            {" · "}
            <b>{formatHours(capacity)}</b> cap
          </>
        )}
      </p>
      <p className="wn-supply-line">
        {noActiveStaff ? (
          <strong>No active staff yet.</strong>
        ) : known ? (
          <strong>
            {needed > 0
              ? verdict(spare)
              : "Nobody has a weekly minimum in hours."}
            {overCapacity && capacity !== null
              ? ` Exceeds straight-time capacity by ${formatHours(minutes - capacity)}.`
              : ""}
          </strong>
        ) : complete ? (
          "Reading everyone's weekly minimum…"
        ) : (
          "These can be compared once every day has loaded."
        )}
        {uncounted > 0 && (
          <Note>
            {uncounted === 1
              ? "1 person's minimum is a number of shifts, so it isn't in the hours."
              : `${uncounted} people's minimums are a number of shifts, so they aren't in the hours.`}
          </Note>
        )}{" "}
        <Link className="btn-link" to="/employees">
          {noActiveStaff ? "Add staff →" : "Review staff hours →"}
        </Link>
      </p>
    </section>
  );
});

function Note({ children }: { children: ReactNode }) {
  return <span className="wn-supply-note"> {children}</span>;
}

function verdict(spare: number) {
  if (spare < 0)
    return `${formatHours(-spare)} short. Weekly demand falls below the combined minimum hours.`;
  if (spare === 0) return "Demand matches the combined minimum hours.";
  return `${formatHours(spare)} above the combined minimum hours.`;
}
