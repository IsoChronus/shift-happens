import { Link } from "react-router";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import type { AttentionSummary } from "../lib/attentionSignals";
import { rangeWithYear } from "../lib/calendar";
import { readCommandResult } from "../lib/ipc";
import type { usePublications } from "./usePublications";
import {
  getShiftCounts,
  scheduleHref,
  type SavedShiftCount,
  type Schedule,
} from "../lib/schedules";
import { plural } from "../lib/text";
import { ownName, planLabel } from "../year/yearPlan";
import { countWord, daysBetween, monthDay, weekdayText } from "./words";

/** "Started Sunday", "Starts in 10 days" */
function startText(start: string, today: string) {
  const days = daysBetween(today, start);
  if (days === 0) return "Starts today";
  if (days === 1) return "Starts tomorrow";
  if (days > 1) return `Starts in ${days} days`;
  return days > -7
    ? `Started ${weekdayText(start)}`
    : `Started ${monthDay(start)}`;
}

/** "target was Dec 20, 4 days ago" */
function targetText(deadline: string, today: string) {
  const days = daysBetween(today, deadline);
  if (days === 0) return "target is today";
  return days < 0
    ? `target was ${monthDay(deadline)}, ${plural(-days, "day")} ago`
    : `target is ${monthDay(deadline)}, in ${plural(days, "day")}`;
}

/** A schedule's name, with its dates when the name doesn't say them. */
function ScheduleName({
  schedule,
  detail,
}: {
  schedule: Schedule;
  detail: string | undefined;
}) {
  const dates = rangeWithYear(schedule.start_date, schedule.end_date);
  const name = ownName(schedule);
  return (
    <p>
      <b>{name ?? dates}</b>
      {name && <span>{dates}</span>}
      {detail && <span>· {detail}</span>}
    </p>
  );
}

function dueTitle(items: AttentionSummary["dueDrafts"]) {
  const late = items.filter((item) => item.overdue).length;
  const one = items.length === 1;
  const state =
    late === items.length
      ? "past"
      : late === 0
        ? "close to"
        : "past or close to";
  return `${countWord(items.length)} ${one ? "schedule is" : "schedules are"} ${state} ${one ? "its" : "their"} publish target`;
}

function countText(count: SavedShiftCount | null | undefined) {
  if (count === undefined) return "Counting shifts…";
  if (count === null) return "Couldn't count the open shifts";
  if (count.total === 0) return "No shifts in it yet";
  return count.open === 0
    ? "Every shift is filled"
    : `${plural(count.open, "shift")} open`;
}

export function DueSchedules({
  items,
  planLabels,
  today,
  refreshVersion,
  selectedKey,
}: {
  items: AttentionSummary["dueDrafts"];
  planLabels: AttentionSummary["planLabels"];
  today: string;
  refreshVersion: number;
  selectedKey?: string | null | undefined;
}) {
  const counts = useAsyncQuery(
    items.length
      ? refreshVersion +
          ":" +
          items.map(({ schedule: s }) => `${s.id}:${s.revision}`).join("|")
      : null,
    async () =>
      new Map(
        readCommandResult(
          await getShiftCounts(items.map(({ schedule }) => schedule.id)),
        ).map((count) => [count.schedule_id, count]),
      ),
  );
  if (!items.length) return null;
  const anyOverdue = items.some((item) => item.overdue);
  return (
    <section
      className={`inbox-card ${anyOverdue ? "is-tier-danger" : "is-tier-warn"}`}
      aria-labelledby="inbox-due"
    >
      <h3 id="inbox-due">{dueTitle(items)}</h3>
      {items.map(({ schedule, deadline, overdue }) => {
        // Null once the read is over without a count for it.
        const count = counts.error
          ? null
          : (counts.data?.get(schedule.id) ??
            (counts.loading ? undefined : null));
        const plan = planLabels.get(schedule.id);
        const label = plan?.label ?? planLabel(schedule);
        const review = overdue || schedule.start_date > today;
        const action = overdue ? "Review & fix" : review ? "Review" : "Open";
        const filled = count ? count.total - count.open : 0;
        const lateDays = overdue
          ? Math.max(1, -daysBetween(today, deadline))
          : 0;
        return (
          <div
            key={schedule.id}
            className={`inbox-row${selectedKey === `draft:${schedule.id}` ? " is-selected" : ""}`}
            data-inbox-row={`draft:${schedule.id}`}
            role="group"
            aria-label={label}
            tabIndex={-1}
          >
            <div className="inbox-row-text">
              <div className="inbox-row-titleline">
                <ScheduleName schedule={schedule} detail={plan?.detail} />
                {overdue ? (
                  <span className="tag tag-danger">Overdue {lateDays}d</span>
                ) : (
                  <span className="tag tag-warn">Due soon</span>
                )}
              </div>
              <small>
                {startText(schedule.start_date, today)}. {countText(count)},{" "}
                {targetText(deadline, today)}
                {counts.error && (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="btn-link"
                      onClick={counts.reload}
                    >
                      Retry
                    </button>
                  </>
                )}
              </small>
            </div>
            {count && count.total > 0 && (
              <span
                className="inbox-progress-group"
                title={`${filled}/${count.total} shifts filled`}
              >
                <span className="inbox-progress" aria-hidden="true">
                  <span style={{ flexGrow: filled }} />
                  {count.open > 0 && <i style={{ flexGrow: count.open }} />}
                </span>
                <span className="inbox-ratio num">
                  {filled}/{count.total}
                </span>
              </span>
            )}
            <div className="inbox-row-actions">
              <Link
                className={`btn${review ? " btn-primary" : ""}`}
                to={scheduleHref(schedule.id) + (review ? "&open=review" : "")}
                aria-label={`${action} ${label}`}
                data-inbox-open
              >
                {action}
              </Link>
            </div>
          </div>
        );
      })}
    </section>
  );
}

type Publications = ReturnType<typeof usePublications>;

export function PublicationActions({
  schedule,
  label,
  publications,
}: {
  schedule: Schedule;
  label: string;
  publications: Publications;
}) {
  const done = schedule.published_on !== null;
  const busy = publications.savingId === schedule.id;
  // Clearing a first publication reverses it. Once staff have an older
  // roster, clearing cannot bring that comparison back.
  const review = !done && schedule.has_published_roster;
  const action = done
    ? busy
      ? "Undoing…"
      : "Undo"
    : busy
      ? "Saving…"
      : "Published today";
  return (
    <>
      {!review && (
        <button
          type="button"
          className={done ? "btn btn-quiet" : "btn btn-primary"}
          aria-label={`${action} · ${label}`}
          aria-disabled={publications.busy || undefined}
          onClick={(event) => {
            if (!publications.busy && event.detail <= 1)
              publications.toggle(schedule);
          }}
        >
          {action}
        </button>
      )}
      <Link
        className={review ? "btn btn-primary" : "btn btn-quiet"}
        to={`/schedules?show=${done ? "final" : "awaiting"}&publish=${encodeURIComponent(schedule.id)}`}
        aria-label={
          review
            ? `Review and record publication for ${label}`
            : `Other date for publication of ${label}`
        }
        data-inbox-open
      >
        {review ? "Review and record…" : "Other date…"}
      </Link>
    </>
  );
}

export function AwaitingPublication({
  publications,
  planLabels,
  today,
  selectedKey,
}: {
  publications: Publications;
  planLabels: AttentionSummary["planLabels"];
  today: string;
  selectedKey?: string | null | undefined;
}) {
  const { schedules, remaining, error, dismissError } = publications;
  if (!schedules.length) return null;
  return (
    <section
      className={`inbox-card ${remaining === 0 ? "is-tier-ok" : "is-tier-warn"}`}
      aria-labelledby="inbox-publish"
    >
      <h3 id="inbox-publish">
        {remaining === 0
          ? "Publication recorded"
          : `${countWord(remaining)} ${remaining === 1 ? "schedule is" : "schedules are"} final but not published`}
      </h3>
      {error && (
        <div role="alert" className="notice notice-error is-dismissible">
          <p>{error}</p>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={dismissError}
          >
            Dismiss
          </button>
        </div>
      )}
      {schedules.map((schedule) => {
        const done = schedule.published_on !== null;
        const plan = planLabels.get(schedule.id);
        const label = plan?.label ?? planLabel(schedule);
        return (
          <div
            key={schedule.id}
            className={`inbox-row${done ? " is-decided" : ""}${selectedKey === `publish:${schedule.id}` ? " is-selected" : ""}`}
            data-inbox-row={`publish:${schedule.id}`}
            role="group"
            aria-label={label}
            tabIndex={-1}
          >
            <div className="inbox-row-text">
              <div className="inbox-row-titleline">
                <ScheduleName schedule={schedule} detail={plan?.detail} />
                {done ? (
                  <span className="tag tag-ok">
                    {schedule.published_on === today
                      ? "Published today"
                      : "Published"}
                  </span>
                ) : (
                  <span className="tag tag-warn">Awaiting publish</span>
                )}
              </div>
              <small>
                {startText(schedule.start_date, today)}.{" "}
                {done
                  ? `Publication date recorded for ${monthDay(schedule.published_on)}.`
                  : schedule.has_published_roster
                    ? "Review changes since the last publication."
                    : "No publish date recorded"}
              </small>
            </div>
            <div className="inbox-row-actions">
              <PublicationActions
                schedule={schedule}
                label={label}
                publications={publications}
              />
            </div>
          </div>
        );
      })}
    </section>
  );
}
