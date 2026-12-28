import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Link } from "react-router";
import { PERIOD_WEEKS, type PeriodWeeks } from "../lib/periods";
import { planChoiceLabel, scheduleHref, type Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import { ScheduleRowMenu } from "./ScheduleRowMenu";
import type { ScheduleActions } from "./scheduleActions";
import {
  dayNumber,
  holidayMarks,
  ownName,
  periodLabel,
  periodOf,
  place,
  placeHolidayMarks,
  publishTarget,
  publishWords,
  scheduleWords,
  shortDate,
  span,
  startHref,
  stateWords,
  type Axis,
  type HolidayMark,
  type OpenPeriod,
  type Period,
  type PlacedHolidayMark,
  type PublishWords,
  type Reminder,
  type ShiftCount,
} from "./yearPlan";

/** Default to at most 1 "Next up" unstarted row; expand remaining gaps on demand. */
const OPEN_ROWS = 1;

type Row = Period & { readonly key: string } & (
    | { readonly schedule: Schedule; readonly open?: undefined }
    | { readonly open: OpenPeriod; readonly schedule?: undefined }
  );

/** Month lines and today, drawn in every row so they read as one line. */
function AxisLines({ axis, today }: { axis: Axis; today: number }) {
  return (
    <>
      {axis.months.map((month) => (
        <i
          key={month.key}
          className="yr-rule"
          style={{ left: `${place(axis, month.start)}%` }}
        />
      ))}
      {today >= axis.start && today < axis.end && (
        <i className="yr-now" style={{ left: `${place(axis, today)}%` }} />
      )}
    </>
  );
}

function Stars({ marks }: { marks: readonly PlacedHolidayMark[] }) {
  return marks.map((mark) => {
    const clustered = (mark.count ?? 1) > 1;
    return (
      <span
        key={`${mark.day}:${mark.label}`}
        role="img"
        tabIndex={0}
        className={`yr-star is-placed${clustered ? " is-cluster" : ""}`}
        style={{ left: `${mark.leftPct}%` }}
        title={mark.label}
        aria-label={`Holiday: ${mark.label}`}
      >
        ★{clustered && <small>{mark.count}</small>}
      </span>
    );
  });
}

function Words({ words }: { words: PublishWords }) {
  return (
    <p className={words.tone === "late" ? "yr-words is-late" : "yr-words"}>
      <b>{words.head}</b>
      <small>{words.sub}</small>
    </p>
  );
}

/** The publish-by date marker on the timeline track. */
function PublishMark({
  axis,
  day,
  kind,
  title,
}: {
  axis: Axis;
  day: number;
  kind: "target" | "late" | "done";
  title: string;
}) {
  if (day < axis.start || day >= axis.end) return null;
  return (
    <i
      className={`yr-mark is-${kind}`}
      style={{ left: `${place(axis, day)}%` }}
      title={title}
    />
  );
}

export function YearAxis({
  axis,
  today,
  schedules,
  overlaps,
  periods,
  weeks,
  onWeeks,
  holidays,
  reminder,
  counts,
  details,
  drafts,
  currentId,
  archivedCount = 0,
  actions,
}: {
  axis: Axis;
  today: string;
  /** The visible schedules, with overlap labels computed against all active schedules. */
  schedules: readonly Schedule[];
  overlaps: ReadonlyMap<string, string>;
  /** Dates still without a schedule; the first one is next to start. */
  periods: readonly OpenPeriod[];
  weeks: PeriodWeeks;
  onWeeks: (weeks: PeriodWeeks) => void;
  /** Ordered by day once when the calendar loads. */
  holidays: readonly HolidayMark[];
  reminder: Reminder;
  counts: ReadonlyMap<string, ShiftCount>;
  details: ReadonlyMap<string, string>;
  drafts: ReadonlyMap<string, readonly Schedule[]>;
  currentId: string | null;
  archivedCount?: number;
  actions: ScheduleActions;
}) {
  const [allOpen, setAllOpen] = useState(false);
  const headTrackRef = useRef<HTMLDivElement>(null);
  const [trackWidth, setTrackWidth] = useState(0);
  useEffect(() => {
    const el = headTrackRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.round(el.clientWidth);
      setTrackWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const todayNumber = dayNumber(today);
  const onAxis = ({ start, end }: Period) =>
    dayNumber(start) < axis.end && dayNumber(end) >= axis.start;
  // A period cut by the right edge comes up whole on the next months.
  const open = periods.filter((p) => onAxis(p) && dayNumber(p.end) < axis.end);
  const shownOpen = allOpen ? open : open.slice(0, OPEN_ROWS);
  const hidden = open.length - shownOpen.length;
  const rows: Row[] = [
    ...schedules.map((schedule) => ({
      ...periodOf(schedule),
      key: schedule.id,
      schedule,
    })),
    ...shownOpen.map((period) => ({
      start: period.start,
      end: period.end,
      key: `open-${period.start}`,
      open: period,
    })),
  ].sort(
    (a, b) =>
      a.start.localeCompare(b.start) ||
      a.end.localeCompare(b.end) ||
      // Of several drafts for the same dates, the current one comes first.
      Number(b.key === currentId) - Number(a.key === currentId),
  );
  const visible = useMemo(
    () =>
      holidays.filter((mark) => mark.day >= axis.start && mark.day < axis.end),
    [holidays, axis.start, axis.end],
  );
  // Keep every holiday marker on one clean strip in the top header so rows stay legible.
  const axisHolidays = useMemo(
    () => placeHolidayMarks(visible, axis, trackWidth > 0 ? trackWidth : 360),
    [visible, axis, trackWidth],
  );
  const rowMarks = rows.map((row) => {
    const first = dayNumber(row.start);
    const last = dayNumber(row.end);
    return holidayMarks(
      visible.filter(({ day }) => day >= first && day <= last),
    );
  });
  const next = periods[0];

  function bar(row: Row) {
    const box = span(axis, dayNumber(row.start), dayNumber(row.end) + 1);
    if (!box) return null;
    const label = periodLabel(row);
    if (row.open)
      return (
        <Link
          className="yr-bar is-open"
          style={box}
          to={startHref(row)}
          title={`${label} · Not started (click to start a new draft)`}
          tabIndex={-1}
        />
      );
    const count = counts.get(row.schedule.id);
    const share =
      count?.total && count.open > 0 ? (count.open / count.total) * 100 : 0;
    const barTip = [
      ownName(row.schedule),
      label,
      stateWords(row.schedule, count),
      details.get(row.schedule.id),
    ]
      .filter(Boolean)
      .join(" · ");
    const isUnpubFinal =
      row.schedule.status === "final" && !row.schedule.published_on;
    const isPubFinal =
      row.schedule.status === "final" && Boolean(row.schedule.published_on);
    return (
      <Link
        className={`yr-bar is-${row.schedule.status}${isUnpubFinal ? " is-unpub" : isPubFinal ? " is-pub" : ""}`}
        style={{ ...box, "--open": `${share}%` } as CSSProperties}
        to={scheduleHref(row.schedule.id)}
        title={barTip}
        tabIndex={-1}
      >
        {share > 0 && <i />}
      </Link>
    );
  }

  function mark(row: Row) {
    const published = row.schedule?.published_on;
    if (published) return null;
    const target = publishTarget(row.start, reminder);
    if (target === null || (row.schedule && row.end < today)) return null;
    return (
      <PublishMark
        axis={axis}
        day={dayNumber(target)}
        kind={target < today ? "late" : "target"}
        title={`Publish target ${shortDate(target)}`}
      />
    );
  }

  return (
    <div className="yr">
      <div
        className={axisHolidays.length > 0 ? "yr-head has-stars" : "yr-head"}
      >
        <div className="yr-track" ref={headTrackRef}>
          <AxisLines axis={axis} today={todayNumber} />
          {axis.months.map((month) => {
            const pct = place(axis, month.start);
            return (
              <span
                key={month.key}
                className={pct > 80 ? "yr-month is-right" : "yr-month"}
                style={{ left: `${pct}%` }}
                aria-hidden="true"
              >
                {month.label}
                {month.year !== null && (
                  <b className="yr-year"> {month.year}</b>
                )}
              </span>
            );
          })}
          <Stars marks={axisHolidays} />
        </div>
      </div>
      {axisHolidays.length > 0 && (
        <p className="visually-hidden">
          Holidays in view: {axisHolidays.map((item) => item.label).join(", ")}
        </p>
      )}
      <ul className="yr-rows">
        {rows.map((row, index) => {
          const label = periodLabel(row);
          const marks = rowMarks[index]!;
          const { schedule } = row;
          const isNext = row.open !== undefined && row.open === next;
          const name = schedule && ownName(schedule);
          const detail = schedule && details.get(schedule.id);
          const overlap = schedule && overlaps.get(schedule.id);
          const fullLabel = schedule
            ? planChoiceLabel(schedule, detail)
            : label;
          const record = schedule?.status === "final" && !schedule.published_on;
          const stateText = schedule
            ? stateWords(schedule, counts.get(schedule.id))
            : row.open.gap
              ? "Not started, fills a gap"
              : "Not started";
          const secondaryParts = [stateText, name, detail].filter(Boolean);
          const secondaryLine = secondaryParts.join(" · ");
          return (
            <li key={row.key} className={isNext ? "yr-row is-next" : "yr-row"}>
              <div className="yr-name">
                {schedule ? (
                  <Link
                    to={scheduleHref(schedule.id)}
                    aria-label={
                      schedule.id === currentId
                        ? `${fullLabel} · Current`
                        : fullLabel
                    }
                    title={[fullLabel, secondaryLine, overlap]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    <b>{label}</b>
                    {schedule.id === currentId && (
                      <span className="tag tag-current">Current</span>
                    )}
                  </Link>
                ) : (
                  <b>{label}</b>
                )}
                {overlap && <span className="tag tag-warn">{overlap}</span>}
                <small className="yr-subline" title={secondaryLine}>
                  {secondaryLine}
                </small>
                {marks.length > 0 && (
                  <span className="visually-hidden">
                    Holidays: {marks.map((item) => item.label).join(", ")}
                  </span>
                )}
              </div>
              <div className="yr-track">
                <AxisLines axis={axis} today={todayNumber} />
                {mark(row)}
                {bar(row)}
              </div>
              <div className="yr-do">
                <Words
                  words={
                    schedule
                      ? scheduleWords(schedule, reminder, today)
                      : publishWords(row.start, reminder, today)
                  }
                />
                <div className="yr-do-actions">
                  {!schedule ? (
                    <>
                      {isNext && (
                        <select
                          aria-label="Default length for unstarted periods"
                          className="yr-inline-length"
                          value={weeks}
                          onChange={(e) =>
                            onWeeks(Number(e.target.value) as PeriodWeeks)
                          }
                        >
                          {PERIOD_WEEKS.map((w) => (
                            <option key={w} value={w}>
                              {w}w
                            </option>
                          ))}
                        </select>
                      )}
                      <Link
                        className={
                          isNext ? "btn btn-sm" : "btn btn-sm btn-quiet"
                        }
                        aria-label={`${isNext ? "Start" : "Plan"} ${label}`}
                        to={startHref(row)}
                      >
                        {isNext ? "Start" : "Plan"}
                      </Link>
                    </>
                  ) : record ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-haspopup="dialog"
                      aria-label={`Record publication of ${fullLabel}`}
                      onClick={() => actions.changes(schedule, "record")}
                    >
                      Record…
                    </button>
                  ) : null}
                  {schedule && (
                    <ScheduleRowMenu
                      schedule={schedule}
                      label={fullLabel}
                      isCurrent={schedule.id === currentId}
                      hasTwin={drafts.has(schedule.id)}
                      inlineRecord={record}
                      actions={actions}
                    />
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {rows.length === 0 && (
        <div className="empty">
          <p>No active schedules in these months.</p>
          <div className="cluster">
            <Link className="btn btn-primary" to="/?open=generate">
              New schedule
            </Link>
            {archivedCount > 0 && (
              <Link className="btn" to="/schedules?show=archived">
                View {plural(archivedCount, "archived schedule")}
              </Link>
            )}
          </div>
        </div>
      )}
      <div className="yr-foot">
        <div className="yr-track" aria-hidden="true">
          {todayNumber >= axis.start &&
            todayNumber < axis.end &&
            (() => {
              const pct = place(axis, todayNumber);
              return (
                <b
                  className={`yr-today${pct > 80 ? " is-right" : ""}`}
                  style={{ left: `${pct}%` }}
                >
                  Today
                </b>
              );
            })()}
        </div>
        {(hidden > 0 || (allOpen && open.length > OPEN_ROWS)) && (
          <button
            type="button"
            className="btn btn-sm btn-quiet yr-rest"
            aria-expanded={allOpen}
            onClick={() => setAllOpen(!allOpen)}
          >
            {allOpen ? "Hide upcoming gaps" : `Show upcoming gaps (${hidden})`}
          </button>
        )}
      </div>
      <p className="yr-legend">
        <span>
          <i className="yr-swatch is-draft" aria-hidden="true" />
          Draft
        </span>
        <span>
          <i className="yr-swatch is-final is-unpub" aria-hidden="true" />
          Final (unpublished)
        </span>
        <span>
          <i className="yr-swatch is-final is-pub" aria-hidden="true" />
          Published final
        </span>
        <span>
          <i className="yr-swatch is-open-share" aria-hidden="true" />
          Open shifts
        </span>
        <span>
          <i className="yr-swatch is-unstarted" aria-hidden="true" />
          Not started
        </span>
        <span>
          <i className="yr-mark is-target" aria-hidden="true" />
          Publish target
        </span>
        <span>
          <i className="yr-mark is-late" aria-hidden="true" />
          Past target
        </span>
        {axisHolidays.length > 0 && (
          <span>
            <i className="yr-star" aria-hidden="true">
              ★
            </i>
            Holiday
          </span>
        )}
        {reminder.kind === "off" && (
          <span>
            Publish reminders are off.{" "}
            <Link to="/settings?tab=rules">Publication settings</Link>
          </span>
        )}
      </p>
    </div>
  );
}
