import { useState } from "react";
import { useAnnouncement } from "../lib/announce";
import { assignmentsInRange, type AssignmentIndex } from "../lib/board";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import { moveDate } from "../lib/localDate";
import { planChoiceDetails, type Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import { LoadError } from "../RecordControls";
import { scheduleDates } from "./causes";
import { useReviewPages } from "../hooks/useReviewPages";
import { neighborRetry } from "./useNeighborShifts";
import {
  countsForRun,
  type Boundary,
  type Neighbor,
  type RunKind,
} from "./useBoundary";

const runLabels: Record<RunKind, string> = {
  work: "workdays",
  night: "nights",
  long: "days with long shifts",
};

function NeighborChoice({
  label,
  neighbor: { options, selected, onChoose },
}: {
  label: string;
  neighbor: Neighbor;
}) {
  const details = planChoiceDetails(options);
  if (options.length === 0) {
    return (
      <div className="field-readonly">
        <span className="field-label">{label}</span>
        <span className="muted">No final schedule</span>
      </div>
    );
  }
  return (
    <label>
      {label}
      <select
        value={selected?.id ?? ""}
        onChange={(e) => onChoose(e.target.value)}
      >
        <option value="">Choose a schedule</option>
        {options.map((s) => (
          <option key={s.id} value={s.id}>
            {[...new Set([s.name, scheduleDates(s)]), details.get(s.id)]
              .filter(Boolean)
              .join(", ")}
          </option>
        ))}
      </select>
    </label>
  );
}

export function BoundaryReview({
  schedule,
  roster,
  policy,
  boundary,
  onReloadNeighbors,
  onOpenAssignment,
}: {
  schedule: Schedule;
  roster?: AssignmentIndex | undefined;
  policy: SchedulingPolicy;
  boundary: Boundary;
  onReloadNeighbors: (() => void) | null;
  onOpenAssignment?: ((assignmentId: string) => void) | undefined;
}) {
  function findBoundaryShift(
    employeeId: string,
    start: string,
    end: string,
    kind: RunKind = "work",
  ): string | null {
    if (!roster) return null;
    const personShifts = roster.byPerson.get(employeeId) ?? [];
    const match = assignmentsInRange(personShifts, start, end).find(
      (r) => !r.open_shift && countsForRun(r, kind),
    );
    return match?.id ?? null;
  }
  const {
    previous,
    next,
    alerts,
    weeks,
    runs,
    longRuns,
    isOvertime,
    hasEdge,
    sides,
    checking,
  } = boundary;
  const neighborKey = `${previous.selected?.id ?? ""}|${next.selected?.id ?? ""}`;
  const [seenNeighborKey, setSeenNeighborKey] = useState(neighborKey);
  const [page, setPage] = useState(0);
  const [showAllWeeks, setShowAllWeeks] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  if (neighborKey !== seenNeighborKey) {
    setSeenNeighborKey(neighborKey);
    if (page !== 0) setPage(0);
  }
  const pages = useReviewPages(alerts, page, setPage, "alerts");
  const threshold = policy.weeklyOvertimeThresholdMinutes;
  useAnnouncement(checking ? "Checking the schedules before and after…" : null);
  useAnnouncement(
    !checking && hasEdge
      ? alerts.length
        ? `${plural(alerts.length, "short rest or overlap", "short rests or overlaps")} between ${sides}.`
        : `No short rest or overlap between ${sides}.`
      : null,
  );
  const knownStart =
    previous.edge && previous.selected
      ? previous.selected.start_date
      : schedule.start_date;
  const knownEnd =
    next.edge && next.selected ? next.selected.end_date : schedule.end_date;
  return (
    <section className="roster-review" aria-label="Adjacent schedules">
      <div className="neighbor-options">
        <NeighborChoice label="Before this one" neighbor={previous} />
        <NeighborChoice label="After this one" neighbor={next} />
      </div>
      <p className="fine-print">
        This does not block finalizing. Only{" "}
        {schedule.status === "final" ? "this schedule" : "this draft"} and the
        final schedules chosen here are counted, so a run of days may be longer
        than shown.
      </p>
      {[previous, next].map(
        (neighbor, i) =>
          neighbor.error && (
            <LoadError
              key={i}
              message={`The schedule ${i === 0 ? "before" : "after"} this one could not be read. ${neighbor.error}`}
              {...neighborRetry(neighbor, onReloadNeighbors)}
            />
          ),
      )}
      {checking ? (
        <p className="status-line">Checking the schedules before and after…</p>
      ) : (
        hasEdge && (
          <>
            {alerts.length ? (
              <div className="notice notice-warn">
                {pages.top}
                <ul className="boundary-alert-list">
                  {pages.visible.map((alert, i) => {
                    const shiftId = alert.assignmentId;
                    return (
                      <li key={i}>
                        {shiftId && onOpenAssignment ? (
                          <button
                            type="button"
                            className="btn-link boundary-alert-link"
                            onClick={() => onOpenAssignment(shiftId)}
                          >
                            {alert.text}
                          </button>
                        ) : (
                          alert.text
                        )}
                      </li>
                    );
                  })}
                </ul>
                {pages.bottom}
              </div>
            ) : (
              <p className="fine-print">
                No short rest or overlap between {sides}.
              </p>
            )}
            {runs.length ? (
              <details
                className="boundary-details"
                open={longRuns > 0 || runs.length <= 6}
              >
                <summary>
                  {plural(runs.length, "run")} of days across the schedules
                  {longRuns > 0 &&
                    `, ${longRuns} over ${plural(policy.maxConsecutiveWorkdays, "day")}`}
                </summary>
                <p className="fine-print">
                  Each date counts once. A long shift lasts 12 hours or more,
                  breaks included.
                </p>
                <ul className="boundary-runs">
                  {runs.map((r, i) => {
                    const shiftId = findBoundaryShift(
                      r.employeeId,
                      r.start,
                      r.end,
                      r.kind,
                    );
                    return (
                      <li key={i} className="boundary-run-row">
                        <div className="boundary-run-main">
                          {shiftId && onOpenAssignment ? (
                            <button
                              type="button"
                              className="btn-link"
                              onClick={() => onOpenAssignment(shiftId)}
                            >
                              <strong>{r.name}</strong>
                            </button>
                          ) : (
                            <strong>{r.name}</strong>
                          )}
                          <span className="tag">
                            {r.count} {runLabels[r.kind]}
                          </span>
                          {r.kind === "work" &&
                            r.count > policy.maxConsecutiveWorkdays && (
                              <span className="tag tag-warn">
                                Over the limit
                              </span>
                            )}
                        </div>
                        <span className="fine-print">
                          {dayTitle(r.start)} – {dayTitle(r.end)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </details>
            ) : (
              <p className="fine-print">
                No one works the last day of one and the first day of the next.
              </p>
            )}
            {Array.from(weeks, ([date, totals]) => {
              const staff = [...totals.values()];
              const weekEnd = moveDate(date, 6);
              const partial = knownStart > date || knownEnd < weekEnd;
              const over = staff.filter(isOvertime).length;
              const otherLabel =
                date < schedule.start_date && previous.selected
                  ? previous.selected.name
                  : weekEnd > schedule.end_date && next.selected
                    ? next.selected.name
                    : previous.selected && !next.selected
                      ? previous.selected.name
                      : next.selected && !previous.selected
                        ? next.selected.name
                        : "Adjacent schedules";
              return (
                <details
                  key={date}
                  className="boundary-details"
                  open={over > 0}
                >
                  <summary>
                    Week of {dayTitle(date)}, {over} over{" "}
                    {formatHours(threshold)}
                  </summary>
                  {partial && (
                    <p className="fine-print">
                      Only {dayTitle(knownStart > date ? knownStart : date)} –{" "}
                      {dayTitle(knownEnd < weekEnd ? knownEnd : weekEnd)} is
                      counted.
                    </p>
                  )}
                  {staff.length === 0 ? (
                    <p className="fine-print">No paid shifts on these days.</p>
                  ) : (
                    (() => {
                      const showingAll = showAllWeeks.has(date) || over === 0;
                      const visibleStaff = showingAll
                        ? staff
                        : staff.filter(isOvertime);
                      return (
                        <>
                          {over > 0 && staff.length > over && (
                            <p className="fine-print">
                              Showing {over} over overtime threshold.{" "}
                              <button
                                type="button"
                                className="btn-link"
                                onClick={() =>
                                  setShowAllWeeks((cur) => {
                                    const next = new Set(cur);
                                    if (next.has(date)) next.delete(date);
                                    else next.add(date);
                                    return next;
                                  })
                                }
                              >
                                {showingAll
                                  ? "Show over-limit only"
                                  : `Show all ${staff.length} staff`}
                              </button>
                            </p>
                          )}
                          <div className="table-wrap boundary-ot-wrap">
                            <table className="data-table boundary-ot-table">
                              <thead>
                                <tr>
                                  <th scope="col">Person</th>
                                  <th scope="col" className="num">
                                    This schedule
                                  </th>
                                  <th scope="col" className="num">
                                    {otherLabel}
                                  </th>
                                  <th scope="col" className="num">
                                    Total
                                  </th>
                                  <th scope="col">Over</th>
                                </tr>
                              </thead>
                              <tbody>
                                {visibleStaff.map((t) => {
                                  const total = t.draft + t.final;
                                  const shiftId = findBoundaryShift(
                                    t.employeeId,
                                    date,
                                    weekEnd,
                                  );
                                  return (
                                    <tr key={t.employeeId}>
                                      <td>
                                        {shiftId && onOpenAssignment ? (
                                          <button
                                            type="button"
                                            className="btn-link"
                                            onClick={() =>
                                              onOpenAssignment(shiftId)
                                            }
                                          >
                                            <strong>{t.name}</strong>
                                          </button>
                                        ) : (
                                          <strong>{t.name}</strong>
                                        )}
                                      </td>
                                      <td className="num display">
                                        {formatHours(t.draft)}
                                      </td>
                                      <td className="num display">
                                        {formatHours(t.final)}
                                      </td>
                                      <td className="num display">
                                        <strong>{formatHours(total)}</strong>
                                      </td>
                                      <td>
                                        {isOvertime(t) ? (
                                          <span className="tag tag-warn">
                                            {formatHours(total - threshold)}
                                          </span>
                                        ) : (
                                          <span className="fine-print">—</span>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </>
                      );
                    })()
                  )}
                </details>
              );
            })}
          </>
        )
      )}
    </section>
  );
}
