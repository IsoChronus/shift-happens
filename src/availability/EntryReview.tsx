import { displayShiftInterval } from "../lib/localDateTime";
import {
  displayFriendlyDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { shortMonths, shortWeekdays, weekdayNames } from "../lib/calendar";
import { positionTitleWithSlot, positionWithSlot } from "../lib/board";
import { memo, useMemo } from "react";
import { Link } from "react-router";
import type { EntryDraft } from "../lib/availabilityPto";
import type { Employee } from "../lib/employees";
import { isActive } from "../lib/records";
import { scheduleHref } from "../lib/schedules";
import { plural } from "../lib/text";
import { LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import {
  approvalOverlap,
  approvedWindows,
  entryHours,
  intervalPreview,
  ownTimeOffConflict,
} from "./intervalPreview";
import { affectedSchedules } from "./requestEffect";
import type { useImpact, useRecurrence } from "./useEntryReview";
export function ImpactPreview({
  impact,
  data,
  editedId,
  employees,
  onLeave,
}: {
  onLeave: (to: string) => void;
  impact: ReturnType<typeof useImpact>;
  data: EntryDraft;
  editedId: string | undefined;
  employees: readonly Employee[];
}) {
  const { query, approved } = impact;
  const windows = useMemo(() => {
    if (!approved.currentData) return null;
    const active = new Set(employees.filter(isActive).map((e) => e.id));
    return approvedWindows(approved.currentData, (id) => active.has(id));
  }, [employees, approved.currentData]);
  const shifts = impact.visible ? query.currentData?.shifts : undefined;
  const schedules = useMemo(
    () => (shifts ? affectedSchedules(shifts) : ""),
    [shifts],
  );
  const withoutCover = useMemo(
    () =>
      shifts?.reduce((n, a) => n + Number(a.replacements?.count === 0), 0) ?? 0,
    [shifts],
  );
  const overlap = shifts
    ? (impact.overlap ?? (windows && approvalOverlap(data, windows, editedId)))
    : null;
  const count = overlap?.coworkers.size;
  const coworkers = count
    ? `${plural(count, "coworker")} off at the same time`
    : overlap && !overlap.own
      ? "No coworker is off then"
      : "";
  // Announce the review once both checks finish.
  useAnnouncement(
    shifts && (overlap || approved.error)
      ? [
          overlap?.own && ownTimeOffConflict,
          coworkers && coworkers + ".",
          `${plural(shifts.length, "affected shift")}${schedules}${withoutCover > 0 ? `, ${withoutCover} with no replacement` : ""}.`,
        ]
          .filter(Boolean)
          .join(" ")
      : "",
  );
  const checking =
    !impact.visible || query.error
      ? ""
      : !shifts
        ? "Checking shifts and possible replacements…"
        : !overlap && !approved.error
          ? "Checking approved time off…"
          : "";
  useAnnouncement(checking);
  if (!impact.visible) return null;
  if (query.error)
    return <LoadError message={query.error} onRetry={query.reload} />;
  if (!query.currentData) return <p>{checking}</p>;
  return (
    <details
      className="entry-impact-fold"
      open={query.currentData.shifts.length > 0 || Boolean(overlap?.own)}
    >
      <summary className="entry-impact-summary">
        <span>
          <strong>
            {plural(query.currentData.shifts.length, "affected shift")}
          </strong>
          {schedules}
        </span>
        <span className="cluster">
          {withoutCover > 0 && (
            <span className="tag tag-warn">{withoutCover} no replacement</span>
          )}
          {overlap && coworkers && (
            <span className={count ? "tag tag-warn" : "tag tag-ok"}>
              {coworkers}
            </span>
          )}
        </span>
      </summary>
      <div className="entry-impact-body">
        {overlap?.own && (
          <p className="notice notice-warn">{ownTimeOffConflict}</p>
        )}
        {approved.error && (
          <LoadError message={approved.error} onRetry={approved.reload} />
        )}
        <AffectedShifts
          shifts={query.currentData.shifts}
          schedules={schedules}
          withoutCover={withoutCover}
          labels={impact.labels}
          employeeId={data.employee_id}
          employees={employees}
          onLeave={onLeave}
        />
      </div>
    </details>
  );
}

// Notes and approval status do not change the replacement review.
const AffectedShifts = memo(function AffectedShifts({
  shifts,
  schedules,
  withoutCover,
  labels,
  employeeId,
  employees,
  onLeave,
}: {
  shifts: NonNullable<ReturnType<typeof useImpact>["query"]["data"]>["shifts"];
  schedules: string;
  withoutCover: number;
  labels: ReadonlyMap<string, string>;
  employeeId: string;
  employees: readonly Employee[];
  onLeave: (to: string) => void;
}) {
  const names = new Map(employees.map((e) => [e.id, e.display_name]));
  return (
    <>
      <div className="impact-head">
        <strong>
          Affected shifts · {shifts.length}
          {schedules}
        </strong>
        {withoutCover > 0 && (
          <strong className="tag tag-warn">
            {withoutCover} with no replacement
          </strong>
        )}
      </div>
      {!shifts.length ? (
        <p className="field-help">No overlapping shifts in active schedules.</p>
      ) : (
        <>
          <p className="field-help">
            Approval leaves shifts unchanged. Options are checked separately on
            each roster and checked again when assigning.
          </p>
          <ul className="impact-list">
            {shifts.map((a) => {
              const roster = labels.get(a.schedule_id) ?? "Schedule";
              const shift =
                displayShiftInterval(a) + " · " + positionWithSlot(a);
              return (
                <li key={a.id} className="impact-item">
                  <div className="impact-item-head">
                    <div className="impact-item-title">
                      <Link
                        title={positionTitleWithSlot(a)}
                        aria-label={shift + " · " + roster}
                        onClick={(e) => {
                          e.preventDefault();
                          onLeave(e.currentTarget.hash.slice(1));
                        }}
                        to={`${scheduleHref(a.schedule_id)}&assignment=${encodeURIComponent(a.id)}`}
                      >
                        {shift}
                      </Link>
                      <small>{roster}</small>
                    </div>
                    <Link
                      className="btn btn-sm impact-cover-btn"
                      aria-label={
                        "Cover this shift · " + shift + " · " + roster
                      }
                      onClick={(e) => {
                        e.preventDefault();
                        onLeave(e.currentTarget.hash.slice(1));
                      }}
                      to={
                        "/?" +
                        new URLSearchParams({
                          id: a.schedule_id,
                          open: "calloff",
                          assignment: a.id,
                          absent: employeeId,
                        }).toString()
                      }
                    >
                      Cover…
                    </Link>
                  </div>
                  <div className="impact-item-meta">
                    {a.locked ? (
                      <span className="tag tag-warn">
                        Locked · Unlock before replacing
                      </span>
                    ) : !a.replacements ? (
                      <span className="tag tag-muted">
                        Exceeds review limit · Check shift directly
                      </span>
                    ) : a.replacements.count === 0 ? (
                      <strong className="tag tag-warn">
                        No eligible replacement
                      </strong>
                    ) : (
                      <span className="tag tag-ok">
                        {a.replacements.count} possible{" "}
                        {a.replacements.count === 1
                          ? "replacement"
                          : "replacements"}
                      </span>
                    )}
                    {!!a.replacements?.shared && (
                      <span className="tag tag-warn">
                        {a.replacements.shared} shared across overlapping shifts
                      </span>
                    )}
                  </div>
                  {!a.locked && a.replacements && a.replacements.count > 0 && (
                    <details className="impact-replacements">
                      <summary>
                        View{" "}
                        {a.replacements.count === 1
                          ? "replacement"
                          : "replacements"}
                      </summary>
                      <ul>
                        {a.replacements.preview.map((option) => (
                          <li key={option.employee_id}>
                            {names.get(option.employee_id) ?? "Employee"}
                            {option.review && " · Review rules"}
                            {option.shared && " · Shared"}
                          </li>
                        ))}
                      </ul>
                      {a.replacements.count > a.replacements.preview.length && (
                        <small>
                          Showing {a.replacements.preview.length}. Open the
                          shift for the full list.
                        </small>
                      )}
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
          <small>
            Covering a shift will prompt to save any pending approval first.
          </small>
        </>
      )}
    </>
  );
});

const RANGE_LIMIT = "Choose a range of up to 370 days.";

export function Recurrence({
  series,
  data,
}: {
  series: ReturnType<typeof useRecurrence>;
  data: EntryDraft;
}) {
  const { active, days, matches, skip, selected, setRepeat, setDays, setSkip } =
    series;
  const noDates =
    !data.start_date || !data.end_date || data.start_date > data.end_date;
  const noHours =
    !data.is_full_day &&
    (!data.start_time || !data.end_time || data.start_time === data.end_time);
  // Without dates or hours, the preview says what to choose.
  const summary = !matches
    ? RANGE_LIMIT
    : noDates
      ? intervalPreview(data)
      : `${selected?.length} ${selected?.length === 1 ? "date" : "dates"} · ${noHours ? intervalPreview(data) : entryHours(data)}`;
  useAnnouncement("entry_type" in data && active ? summary : "");
  if (!("entry_type" in data)) return null;
  // `skip` also keeps dates that another range or weekday left out.
  const skipped = matches?.filter((date) => skip.has(date)).length ?? 0;
  const weekdaysOnly =
    days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d));
  const weekendsOnly =
    days.length === 2 && days.includes(0) && days.includes(6);
  const noMatches = Array.isArray(matches) && matches.length === 0;
  return (
    <>
      <label className="choice-line">
        <input
          type="checkbox"
          checked={active}
          onChange={(e) => {
            const checked = e.target.checked;
            setRepeat(checked);
            if (checked && days.length === 0) {
              const parsed = parseLocalDate(data.start_date);
              if (parsed.ok) setDays([localWeekday(parsed.value)]);
            }
          }}
        />
        Repeat on selected weekdays
      </label>
      {active && (
        <div className="roster-review">
          <div className="weekday-choices-bar">
            <div
              className="weekday-choices"
              role="group"
              aria-label="Repeat on"
            >
              {shortWeekdays.map((day, i) => (
                <button
                  key={day}
                  className="btn btn-sm"
                  type="button"
                  aria-label={weekdayNames[i]}
                  aria-pressed={days.includes(i)}
                  onClick={() =>
                    setDays((current) =>
                      current.includes(i)
                        ? current.filter((d) => d !== i)
                        : [...current, i],
                    )
                  }
                >
                  {day}
                </button>
              ))}
            </div>
            <div className="cluster cluster-tight">
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                aria-pressed={weekdaysOnly}
                onClick={() => setDays([1, 2, 3, 4, 5])}
              >
                Mon–Fri
              </button>
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                aria-pressed={weekendsOnly}
                onClick={() => setDays([0, 6])}
              >
                Weekends
              </button>
            </div>
          </div>
          {!matches ? (
            <p className="field-error">{RANGE_LIMIT}</p>
          ) : noDates ? (
            <p className="field-help">{intervalPreview(data)}</p>
          ) : noMatches ? (
            <p className="field-error">
              No matching weekdays in this date range.
            </p>
          ) : (
            <>
              <strong>
                {selected?.length} {selected?.length === 1 ? "date" : "dates"}
                {!noHours && ` · ${entryHours(data)}`}
              </strong>
              {noHours && (
                <p className="field-error">{intervalPreview(data)}</p>
              )}
              <div className="cluster-between">
                <p className="field-help">
                  Uncheck exceptions. You can edit one saved date or change it
                  and the following dates together.
                </p>
                {skipped > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-quiet"
                    onClick={() => setSkip(new Set())}
                  >
                    Reset exclusions
                  </button>
                )}
              </div>
              <details className="recurrence-dates-disclosure">
                <summary>
                  Exclude specific dates
                  {skipped > 0 ? ` (${skipped} skipped)` : ""}
                </summary>
                <RecurrenceDates
                  matches={matches}
                  skip={skip}
                  setSkip={setSkip}
                />
              </details>
            </>
          )}
        </div>
      )}
    </>
  );
}

// Editing notes or hours leaves the (potentially year-long) date list intact.
const RecurrenceDates = memo(function RecurrenceDates({
  matches,
  skip,
  setSkip,
}: Pick<ReturnType<typeof useRecurrence>, "skip" | "setSkip"> & {
  matches: string[];
}) {
  const byMonth = useMemo(() => {
    const groups: { key: string; label: string; dates: string[] }[] = [];
    for (const date of matches) {
      const key = date.slice(0, 7);
      const last = groups.at(-1);
      if (last && last.key === key) {
        last.dates.push(date);
      } else {
        const m = Number(date.slice(5, 7)) - 1;
        groups.push({
          key,
          label: `${shortMonths[m] ?? key} ${date.slice(0, 4)}`,
          dates: [date],
        });
      }
    }
    return groups;
  }, [matches]);
  return (
    <div className="recurrence-months">
      {byMonth.map((group) => (
        <div key={group.key} className="recurrence-month-group">
          <strong className="recurrence-month-label">{group.label}</strong>
          <div className="recurrence-dates">
            {group.dates.map((date) => {
              const parsed = parseLocalDate(date);
              const shortDay = parsed.ok
                ? `${shortWeekdays[localWeekday(parsed.value)]} ${parsed.value.day}`
                : displayFriendlyDate(date);
              return (
                <label
                  key={date}
                  className="choice-line"
                  aria-label={displayFriendlyDate(date)}
                >
                  <input
                    type="checkbox"
                    checked={!skip.has(date)}
                    onChange={(e) => {
                      const next = new Set(skip);
                      if (e.target.checked) next.delete(date);
                      else next.add(date);
                      setSkip(next);
                    }}
                  />
                  {shortDay}
                </label>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
});
