import { memo, useMemo } from "react";
import { Link } from "react-router";
import { LoadError } from "../RecordControls";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours } from "../lib/duration";
import { listEmployees, type Employee } from "../lib/employees";
import { minimumsTotal } from "./weeklyNeedsData";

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
 * Compact 1-row KPI summary comparing weekly shift demand with combined
 * staff minimums and straight-time capacity.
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
  const belowMin = known && needed > 0 && spare < 0;
  const uncounted = minimums?.countedInShifts ?? 0;

  let statusTag: { cls: string; text: string } | null = null;
  if (noActiveStaff) {
    statusTag = { cls: "tag-warn", text: "No active staff" };
  } else if (known) {
    if (belowMin) {
      statusTag = {
        cls: "tag-warn",
        text: `${formatHours(-spare)} below staff minimums`,
      };
    } else if (overCapacity && capacity !== null) {
      statusTag = {
        cls: "tag-danger",
        text: `${formatHours(minutes - capacity)} over straight-time cap`,
      };
    } else if (uncounted > 0) {
      statusTag = {
        cls: "tag-muted",
        text: "Includes shift-count mins",
      };
    } else if (capacity !== null && needed > 0) {
      statusTag = { cls: "tag-ok", text: "Within est. capacity" };
    }
  }

  return (
    <section className="wn-supply" aria-label="Weekly demand vs staff hours">
      <div className="wn-supply-item">
        <span className="wn-supply-label">Demand</span>
        <strong className="display">
          {complete ? formatHours(minutes) : "–"}
        </strong>
        <span className="fine-print">
          ({shifts} {shifts === 1 ? "shift" : "shifts"})
        </span>
      </div>
      <div className="wn-supply-item">
        <span className="wn-supply-label">Staff minimums</span>
        <strong className="display">
          {minimums ? formatHours(needed) : "–"}
        </strong>
        {uncounted > 0 && (
          <span
            className="fine-print"
            title={`${uncounted} ${uncounted === 1 ? "person uses" : "people use"} shift-count minimums`}
          >
            (+{uncounted} by shift)
          </span>
        )}
      </div>
      {capacity !== null && !noActiveStaff && (
        <div
          className="wn-supply-item"
          title="Upper bound before availability, time off, and restrictions"
        >
          <span className="wn-supply-label">Max straight-time (est.)</span>
          <strong className="display">{formatHours(capacity)}</strong>
        </div>
      )}
      <div className="wn-supply-end">
        {statusTag && (
          <span className={`tag ${statusTag.cls}`}>{statusTag.text}</span>
        )}
        <Link className="btn-link" to="/employees">
          {noActiveStaff ? "Add staff →" : "Review staff →"}
        </Link>
      </div>
    </section>
  );
});
