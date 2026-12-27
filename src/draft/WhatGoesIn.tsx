import { Fragment, type ReactNode } from "react";
import { Link } from "react-router";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckIcon,
} from "../components/icons";
import { LoadingLine } from "../components/LoadingLine";
import { calendarHref } from "../lib/availabilityPto";
import { formatHours } from "../lib/duration";
import type { AppError } from "../lib/ipc";
import type { GenerationReadiness } from "../lib/generation";
import { dayAndTime, dayTitle } from "../lib/handoffWeeks";
import { inclusiveEnd } from "../lib/localDate";
import { plural } from "../lib/text";
import { Popover } from "../Popover";
import { LoadError } from "../RecordControls";
import { periodLabelWithYear, periodOf } from "../year/yearPlan";
import { FatalDetails } from "./BuildNotes";
import {
  minimumsAgainstHours,
  peopleList,
  requestsElsewhere,
  shiftsAWeek,
} from "./draftText";

/** "ok" is counted in, "check" is worth a look, "needed" has to be set up. */
type Tone = "ok" | "check" | "needed";

function Item({
  tone,
  title,
  children,
}: {
  tone: Tone;
  title: string;
  children?: ReactNode;
}) {
  return (
    <li className={`is-${tone}`}>
      {tone === "ok" ? (
        <CheckIcon />
      ) : tone === "needed" ? (
        <AlertCircleIcon />
      ) : (
        <AlertTriangleIcon />
      )}
      <div>
        <b>
          {tone !== "ok" && (
            <span className="visually-hidden">
              {tone === "check" ? "To check: " : "Needed first: "}
            </span>
          )}
          {title}
        </b>
        {children}
      </div>
    </li>
  );
}

const needsDay = (date: string) => `/positions-coverage?date=${date}`;

/** Shifts that nobody can be left for, however the draft is built. */
function StaysOpen({ ready }: { ready: GenerationReadiness }) {
  const { gaps, daily_shortfalls } = ready.capacity;
  const staff = ready.active_employee_count;
  const open = daily_shortfalls.reduce((sum, day) => sum + day.open, 0);
  const worst = [...gaps].sort((a, b) => b.required - a.required)[0];
  if (staff === 0 || (open === 0 && !worst)) return null;
  return (
    <Item
      tone="check"
      title={
        open > 0
          ? `At least ${plural(open, "shift")} will stay open`
          : "Too few people at the busiest time"
      }
    >
      <span>
        {open > 0 && worst
          ? `${plural(daily_shortfalls.length, "day needs", "days need")} more shifts than you have people, and ${worst.required} are needed at once on ${dayAndTime(worst.at)}.`
          : open > 0
            ? `${plural(daily_shortfalls.length, "day needs", "days need")} more shifts than you have people, and nobody gets two shifts on one day.`
            : `${worst!.required} are needed at once on ${dayAndTime(worst!.at)}, and you have ${staff}.`}
      </span>
      <details>
        <summary>See shortfall details</summary>
        {daily_shortfalls.length > 0 && (
          <>
            {gaps.length > 0 && (
              <p className="fine-print">Daily shift shortfalls</p>
            )}
            <ul className="draft-days">
              {daily_shortfalls.map((day) => (
                <li key={day.date}>
                  <Link to={needsDay(day.date)}>{dayTitle(day.date)}</Link>{" "}
                  {day.open + staff} shifts, at least {day.open} open
                </li>
              ))}
            </ul>
          </>
        )}
        {gaps.length > 0 && (
          <>
            {daily_shortfalls.length > 0 && (
              <p className="fine-print">Peak simultaneous coverage gaps</p>
            )}
            <ul className="draft-days">
              {gaps.map((gap) => (
                <li key={gap.at}>
                  {dayAndTime(gap.at)}: {gap.required} needed at once.{" "}
                  {gap.coverage_dates.map((date, index) => (
                    <Fragment key={date}>
                      {index > 0 && ", "}
                      <Link to={needsDay(date)}>{dayTitle(date)}</Link>
                    </Fragment>
                  ))}
                </li>
              ))}
            </ul>
          </>
        )}
      </details>
    </Item>
  );
}

interface Named {
  ready: GenerationReadiness;
  /** What to call each active person in a list. */
  names: ReadonlyMap<string, string>;
}

/** The seam with the schedule before. Nothing is carried over from it. */
function Before({ ready }: { ready: GenerationReadiness }) {
  const before = ready.previous_schedule;
  if (!before || before.gap_days > 6) return null;
  const late = before.late_shift_count;
  return (
    <Item
      tone="check"
      title={`Follows ${periodLabelWithYear(periodOf(before))}`}
    >
      <span>
        Hours, rest and days in a row start from zero here.{" "}
        {late > 0 &&
          `${plural(late, "shift")} from before ${late === 1 ? "runs" : "run"} into the first day. `}
        Check the first days before you keep the draft.
      </span>
    </Item>
  );
}

export function WhatGoesIn({
  ready,
  names,
  error,
  message,
  loading,
  checking,
  onRetry,
}: {
  ready: GenerationReadiness | null;
  names: Named["names"];
  /** A setup problem the check itself found. */
  error: AppError | null;
  /** The check did not finish. */
  message: string;
  /** Nothing to show yet. */
  loading: boolean;
  /** What is shown is being checked again. */
  checking: boolean;
  onRetry: () => void;
}) {
  const setupMissing =
    ready !== null &&
    (ready.planned_slot_count === 0 || ready.active_employee_count === 0);

  const minWords = ready ? minimumsAgainstHours(ready) : null;
  const weekText = ready ? shiftsAWeek(ready.weeks) : null;
  const elsewhereText = ready
    ? requestsElsewhere(ready.requested_time_off_elsewhere)
    : null;
  const nightsNeededMissing =
    ready !== null &&
    ready.active_employee_count > 0 &&
    ready.night_shift_count > 0 &&
    ready.night_employees.length === 0;

  return (
    <>
      <div className="cluster-between">
        <h2>What goes in</h2>
        <div className="cluster">
          {checking && ready && <span className="fine-print">Updating…</span>}
          {ready && !message && !setupMissing && (
            <Popover
              className="btn btn-sm btn-quiet"
              align="left"
              panelLabel="How a draft is built"
              panelClassName="draft-how-popover"
              label="How it builds"
            >
              <p>
                Nobody gets two shifts on one schedule day, less rest than your
                rules ask for, or more days in a row than they allow. A shift
                that cannot be filled within the rules stays open for you.
              </p>
              <p>
                Hours, minimums, limits and overtime count this schedule only,
                not other schedules or your payroll system. The shifts hold{" "}
                {formatHours(ready.capacity.paid_minutes)} in all, with{" "}
                {ready.capacity.peak} people needed at the busiest time.
              </p>
              <p>
                Days in a row count by schedule date, even when a shift starts
                the next day. Overlap and rest use local clock times without
                adjusting for daylight saving time.
              </p>
            </Popover>
          )}
        </div>
      </div>
      {message && <LoadError message={message} onRetry={onRetry} />}
      {error && <FatalDetails error={error} />}
      {loading && (
        <LoadingLine text="Checking your weekly needs, people and rules…" />
      )}
      {ready && !message && (
        <div
          className={checking ? "is-refreshing" : undefined}
          inert={checking || undefined}
          aria-busy={checking}
        >
          {setupMissing ? (
            <ul className="draft-list">
              {ready.planned_slot_count === 0 && (
                <Item tone="needed" title="No shifts planned for these dates">
                  <span>
                    Add weekly coverage needs first.{" "}
                    <Link to="/positions-coverage">Open Weekly needs</Link>
                  </span>
                </Item>
              )}
              {ready.active_employee_count === 0 && (
                <Item tone="needed" title="Nobody to schedule">
                  <span>
                    Add at least one active person.{" "}
                    <Link to="/employees">Add people</Link>
                  </span>
                </Item>
              )}
            </ul>
          ) : (
            <>
              <ul className="draft-list">
                <StaysOpen ready={ready} />
                <Before ready={ready} />
                {nightsNeededMissing && (
                  <Item tone="check" title="Nobody can work nights">
                    <span>
                      {plural(ready.night_shift_count, "night shift")} will stay
                      open. <Link to="/employees">Open Staff</Link>
                    </span>
                  </Item>
                )}
                {ready.requested_time_off.entry_count > 0 && (
                  <Item
                    tone="check"
                    title={plural(
                      ready.requested_time_off.entry_count,
                      "request is waiting",
                      "requests are waiting",
                    )}
                  >
                    <span>
                      {peopleList(ready.requested_time_off.employees, names)}.
                      Avoided where possible, not promised until answered.{" "}
                      <Link
                        to={calendarHref({
                          employee_id: null,
                          start_date: ready.requested_time_off.start_date,
                        })}
                      >
                        Open Time off
                      </Link>
                    </span>
                  </Item>
                )}
                {minWords?.belowAverage && (
                  <Item tone="check" title={minWords.title}>
                    <span>{minWords.detail}</span>
                  </Item>
                )}
              </ul>

              <div className="draft-summary-ok" aria-label="Ready inputs">
                <div className="draft-summary-ok-line">
                  <CheckIcon />
                  <span>
                    <strong>{plural(ready.planned_slot_count, "shift")}</strong>
                    {" · "}
                    <strong>
                      {plural(ready.active_employee_count, "person", "people")}
                    </strong>
                    {ready.night_shift_count > 0 && !nightsNeededMissing
                      ? ` (${ready.night_employees.length === ready.active_employee_count ? "all nights" : `${ready.night_employees.length} nights`})`
                      : ""}
                    {" · "}
                    {ready.approved_time_off.entry_count > 0
                      ? `${plural(ready.approved_time_off.employees.length, "person", "people")} on PTO`
                      : "No approved PTO"}
                  </span>
                </div>
                <details className="draft-ok-details">
                  <summary>Input details</summary>
                  <ul className="draft-days">
                    <li>
                      <strong>Shifts:</strong>{" "}
                      {weekText && ready.weeks.length > 1
                        ? `${weekText}, from weekly needs`
                        : "From weekly needs"}{" "}
                      ({formatHours(ready.capacity.paid_minutes)} total, peak{" "}
                      {ready.capacity.peak})
                      {ready.adjusted_dates.length > 0 && (
                        <>
                          {" · "}
                          {plural(ready.adjusted_dates.length, "date override")}
                          :{" "}
                          {ready.adjusted_dates.map((date, idx) => (
                            <Fragment key={date}>
                              {idx > 0 && ", "}
                              <Link to={needsDay(date)}>{dayTitle(date)}</Link>
                            </Fragment>
                          ))}
                        </>
                      )}
                    </li>
                    {ready.night_shift_count > 0 &&
                      !nightsNeededMissing &&
                      ready.night_employees.length <
                        ready.active_employee_count && (
                        <li>
                          <strong>Night-eligible:</strong>{" "}
                          {peopleList(ready.night_employees, names)}
                        </li>
                      )}
                    {ready.approved_time_off.entry_count > 0 && (
                      <li>
                        <strong>Approved time off:</strong>{" "}
                        {peopleList(ready.approved_time_off.employees, names)}
                      </li>
                    )}
                    {elsewhereText &&
                      ready.requested_time_off.entry_count === 0 && (
                        <li>
                          {elsewhereText}{" "}
                          <Link
                            to={calendarHref({
                              employee_id: null,
                              start_date:
                                ready.requested_time_off_elsewhere.start_date,
                            })}
                          >
                            Open Time off
                          </Link>
                        </li>
                      )}
                    {minWords && !minWords.belowAverage && (
                      <li>
                        <strong>{minWords.title}:</strong> {minWords.detail}
                      </li>
                    )}
                    {ready.partial_minimum_periods.length > 0 && (
                      <li>
                        <strong>Partial minimum periods:</strong>{" "}
                        {ready.partial_minimum_periods.map((p, idx) => (
                          <Fragment key={`${p.period}/${p.start_date}`}>
                            {idx > 0 && "; "}
                            {p.period === "week"
                              ? "Workweek"
                              : "Two weeks"}{" "}
                            {periodLabelWithYear({
                              start: p.start_date,
                              end:
                                inclusiveEnd(p.end_exclusive) ??
                                p.end_exclusive,
                            })}{" "}
                            ({plural(p.employee_count, "person", "people")})
                          </Fragment>
                        ))}
                      </li>
                    )}
                  </ul>
                </details>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
