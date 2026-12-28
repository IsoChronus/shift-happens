import { shortWeekdays } from "../lib/calendar";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { LoadError } from "../RecordControls";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  boardShiftClock,
  employeeLabel,
  isOpen,
  positionDescriptionWithSlot,
  positionLabel,
  positionTitle,
  positionTitleWithSlot,
  positionWithSlot,
  type NeighborIndex,
} from "../lib/board";
import { handoffTimeline } from "../lib/handoffTimeline";
import { dayTitle, handoffWeeks, placeAxisLabels } from "../lib/handoffWeeks";
import { moveDate } from "../lib/localDate";
import { clockWithDay as clock, localMinutes } from "../lib/localTime";
import { PERIOD_WEEKS, type PeriodWeeks } from "../lib/periods";
import { HandoffWeeks } from "./HandoffWeeks";
import { LockIcon, NoteIcon } from "./Magnet";
import { neighborRetry } from "./useNeighborShifts";
import type { Assignment, Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import {
  timeOfDayClass,
  timeOfDayCode,
  timeOfDayCodeTitle,
  timeOfDayOf,
  timeOfDayTitle,
} from "../lib/timeOfDay";
import { adjacentCoverage, type AssignmentIssue } from "../lib/validation";

function periods(start: number, end: number) {
  const result = [];
  for (let t = start; t < end;) {
    const hour = (t / 60) % 24;
    const [time, until] =
      hour < 7
        ? (["night", 7] as const)
        : hour < 15
          ? (["day", 15] as const)
          : hour < 23
            ? (["evening", 23] as const)
            : (["night", 31] as const);
    const next = Math.min(end, t + (until - hour) * 60);
    const short = next - t < 105;
    result.push({
      label: short ? timeOfDayCode[time] : timeOfDayTitle[time],
      title: short ? timeOfDayCodeTitle[time] : timeOfDayTitle[time],
      t,
      next,
    });
    t = next;
  }
  return result;
}

/** Circadian low-alertness windows (0200–0600) intersecting [start, end]. */
function woclBands(start: number, end: number) {
  const bands: { key: string; from: number; to: number }[] = [];
  for (const offset of [0, 1440]) {
    const from = Math.max(start, offset + 120);
    const to = Math.min(end, offset + 360);
    if (to > from) bands.push({ key: `${from}-${to}`, from, to });
  }
  return bands;
}

/** Short overlaps between shifts that start at different times. */
function handoffZones(bars: readonly { start: number; end: number }[]) {
  const shifts = bars.filter(
    (bar, i) =>
      bar.start !== bars[i - 1]?.start || bar.end !== bars[i - 1]?.end,
  );
  const zones = new Map<
    string,
    { key: string; start: number; end: number; label: string }
  >();
  for (const [i, shift] of shifts.entries()) {
    for (let j = i + 1; j < shifts.length; j++) {
      const later = shifts[j]!;
      if (later.start >= shift.end) break;
      if (later.start === shift.start) continue;
      const start = later.start;
      const end = Math.min(shift.end, later.end);
      const minutes = end - start;
      if (minutes < 10 || minutes > 120) continue;
      const key = `${start}-${end}`;
      zones.set(key, {
        key,
        start,
        end,
        label: `Handoff overlap ${clock(start)}–${clock(end)} (${minutes} min)`,
      });
    }
  }
  return [...zones.values()];
}

interface DayGroup {
  rows: Assignment[];
  assigned: number;
  problems: number;
  error: boolean;
}

type HandoffProps = {
  /** Shifts of the schedules beside this one are shown, but cannot be opened. */
  scheduleId: string;
  refresh: number | null;
  onReloadNeighbors: (() => void) | null;
  neighborWindows: NeighborIndex["neighborWindows"];
  positionRank: (id: string) => number;
  startDate: string;
  endDate: string;
  today: string;
  todayInRange: boolean;
  schedules: readonly Schedule[];
  /** True for Day hourly timeline; false for multi-week overview. */
  dayOpen: boolean;
  onDayOpen: (open: boolean) => void;
  days: readonly { date: string; weekday: number; inRange: boolean }[];
  date: string;
  assignments: readonly Assignment[];
  issues: ReadonlyMap<string, AssignmentIssue> | undefined;
  coverageNotice: string | undefined;
  selectedId: string;
  focusRequest: number;
  onDate: (date: string) => void;
  onSelect: ((a: Assignment) => void) | undefined;
  onNext: (() => void) | undefined;
};

export function DayHandoffView(
  props: HandoffProps & {
    /** How many weeks are shown, and their first and last dates. */
    weeks?: PeriodWeeks;
    firstDate?: string;
    lastDate?: string;
  },
) {
  const {
    weeks,
    firstDate,
    lastDate,
    days,
    date,
    assignments,
    positionRank,
    startDate,
    endDate,
    coverageNotice,
    issues,
    dayOpen,
    onDayOpen,
    onDate,
  } = props;
  const modeSwitchRef = useRef<HTMLButtonElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const [sharedMinute, setSharedMinute] = useState<number | null>(null);

  const ownDays = firstDate && lastDate ? null : days;
  const dates = useMemo(() => {
    if (ownDays) return ownDays.map((d) => d.date);
    const range: string[] = [];
    for (
      let at: string | null | undefined = firstDate;
      at && lastDate && at <= lastDate && range.length < 42;
      at = moveDate(at, 1)
    )
      range.push(at);
    return range;
  }, [ownDays, firstDate, lastDate]);
  const model = useMemo(
    () =>
      dayOpen
        ? null
        : handoffWeeks(dates, assignments, positionRank, startDate, endDate),
    [dayOpen, dates, assignments, positionRank, startDate, endDate],
  );
  const weekDays = useMemo(() => {
    const index = days.findIndex((d) => d.date === date);
    const from = Math.max(0, Math.floor(index / 7) * 7);
    return days.slice(from, from + 7);
  }, [days, date]);

  const shownDay = useRef<HTMLButtonElement>(null);
  const byDate = useMemo(() => {
    const groups = new Map<string, DayGroup>();
    if (!dayOpen) return groups;
    for (const assignment of assignments) {
      const day = assignment.schedule_date;
      let group = groups.get(day);
      if (!group) {
        group = { rows: [], assigned: 0, problems: 0, error: false };
        groups.set(day, group);
      }
      group.rows.push(assignment);
      const open = isOpen(assignment);
      const issue = issues?.get(assignment.id);
      if (!open) group.assigned++;
      if (open || issue) group.problems++;
      if (issue?.severity === "error") group.error = true;
    }
    return groups;
  }, [dayOpen, assignments, issues]);

  const canStepPrevWeek = useMemo(() => {
    const firstShown = weekDays[0]?.date;
    return Boolean(firstShown && firstShown > startDate);
  }, [weekDays, startDate]);
  const canStepNextWeek = useMemo(() => {
    const lastShown = weekDays.at(-1)?.date;
    return Boolean(lastShown && lastShown < endDate);
  }, [weekDays, endDate]);
  function stepWeek(delta: -7 | 7) {
    const shifted = moveDate(date, delta);
    const clamped =
      shifted < startDate ? startDate : shifted > endDate ? endDate : shifted;
    if (clamped !== date) onDate(clamped);
  }

  const dayStrip = dayOpen && (
    <div className="handoff-day-strip" role="group" aria-label="Day">
      {days.length > 7 && (
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          disabled={!canStepPrevWeek}
          aria-label="Previous week"
          title="Previous week"
          onClick={() => stepWeek(-7)}
        >
          ‹
        </button>
      )}
      {weekDays.map((d) => {
        const {
          rows = [],
          assigned = 0,
          problems = 0,
          error,
        } = byDate.get(d.date) ?? {};
        return (
          <button
            type="button"
            key={d.date}
            className="handoff-day-pill"
            title={`${dayTitle(d.date)} · ${assigned} of ${plural(rows.length, "shift")} filled`}
            disabled={!d.inRange}
            ref={date === d.date ? shownDay : undefined}
            aria-pressed={date === d.date}
            onClick={() => onDate(d.date)}
          >
            <strong>
              {shortWeekdays[d.weekday]} {Number(d.date.slice(-2))}
            </strong>
            <span className="handoff-day-ratio">
              {assigned}/{rows.length}
              {problems > 0 && (
                <b className={error ? "is-error" : "is-warn"}>
                  <span aria-hidden="true">
                    {" "}
                    {error ? "!" : "▲"}
                    {problems}
                  </span>
                  <span className="visually-hidden">
                    , {plural(problems, "issue")}
                    {error ? ", with errors" : ""}
                  </span>
                </b>
              )}
            </span>
          </button>
        );
      })}
      {days.length > 7 && (
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          disabled={!canStepNextWeek}
          aria-label="Next week"
          title="Next week"
          onClick={() => stepWeek(7)}
        >
          ›
        </button>
      )}
    </div>
  );

  const openDay = useCallback(
    (day: string) => {
      onDate(day);
      onDayOpen(true);
      focusAfterRender(() => modeSwitchRef.current);
    },
    [onDate, onDayOpen, focusAfterRender],
  );

  function showWeeks() {
    onDayOpen(false);
    const day = date < startDate ? startDate : date > endDate ? endDate : date;
    const find = (selector: string) =>
      shell.current?.querySelector<HTMLElement>(selector);
    focusAfterRender(
      () =>
        find(`[data-day="${day}"] h3 button:enabled`) ??
        find("[data-day] h3 button:enabled") ??
        find("[data-day] button:enabled"),
    );
  }

  const shownWeeks =
    weeks ?? PERIOD_WEEKS.find((n) => n * 7 >= dates.length) ?? 6;

  const modeSwitch = (
    <div className="segmented" role="group" aria-label="Handoff view">
      <button
        ref={modeSwitchRef}
        type="button"
        aria-pressed={dayOpen}
        onClick={() => onDayOpen(true)}
      >
        Day
      </button>
      <button type="button" aria-pressed={!dayOpen} onClick={showWeeks}>
        {shownWeeks === 1 ? "Week" : `${shownWeeks} weeks`}
      </button>
    </div>
  );

  return (
    <div className={`handoff-shell${dayOpen ? "" : " is-weeks"}`} ref={shell}>
      {model && (
        <>
          {coverageNotice && (
            <p className="notice notice-warn">{coverageNotice}</p>
          )}
          {model.unreadable > 0 && (
            <p className="notice notice-error">
              {plural(model.unreadable, "shift")} left out because the stored
              times cannot be read.
            </p>
          )}
          <HandoffWeeks
            model={model}
            modeSwitch={modeSwitch}
            weeks={shownWeeks}
            date={date}
            startDate={startDate}
            issues={props.issues}
            selectedId={props.selectedId}
            focusRequest={props.focusRequest}
            onOpenDay={openDay}
            onSelect={props.onSelect}
          />
        </>
      )}
      {dayOpen && (
        <OperationalDay
          {...props}
          modeSwitch={modeSwitch}
          dayStrip={dayStrip}
          shownDay={shownDay}
          byDate={byDate}
          sharedMinute={sharedMinute}
          onSharedMinute={setSharedMinute}
        />
      )}
    </div>
  );
}

function OperationalDay({
  scheduleId,
  schedules,
  refresh,
  onReloadNeighbors,
  positionRank,
  modeSwitch,
  dayStrip,
  shownDay,
  byDate,
  date,
  today,
  todayInRange,
  issues,
  coverageNotice: currentNotice,
  selectedId,
  onDate,
  onSelect,
  onNext,
  sharedMinute,
  onSharedMinute,
}: HandoffProps & {
  modeSwitch: ReactNode;
  dayStrip: ReactNode;
  shownDay: RefObject<HTMLButtonElement | null>;
  byDate: ReadonlyMap<string, DayGroup>;
  sharedMinute: number | null;
  onSharedMinute: (minute: number | null) => void;
}) {
  const fixed = (a: Assignment) => !onSelect || a.schedule_id !== scheduleId;
  const scrubber = useRef<HTMLInputElement>(null);
  const [entry, setEntry] = useState({ date, minute: sharedMinute });
  const entryMinute = entry.date === date ? entry.minute : sharedMinute;

  const model = useMemo(
    () =>
      handoffTimeline(
        date,
        byDate.get(date)?.rows ?? [],
        positionRank,
        issues,
        [
          byDate.get(moveDate(date, -1))?.rows ?? [],
          byDate.get(moveDate(date, 1))?.rows ?? [],
        ],
        entryMinute,
      ),
    [date, byDate, positionRank, issues, entryMinute],
  );
  const sources = useMemo(
    () =>
      model?.review.size ? schedules.filter((s) => model.review.has(s.id)) : [],
    [model, schedules],
  );
  const adjacent = useAsyncQuery(
    sources.length && refresh !== null
      ? JSON.stringify([refresh, ...sources.map((s) => [s.id, s.revision])])
      : null,
    async () => {
      const reports = await Promise.all(
        sources.map((schedule) =>
          adjacentCoverage(schedule, {
            schedule,
            rows: model!.review.get(schedule.id)!,
          }),
        ),
      );
      return {
        blocked: new Set(
          reports.flatMap((report) => [...report.blocked.keys()]),
        ),
        provisional: reports.some((report) => report.provisional),
      };
    },
  );
  const reviewed = adjacent.currentData;
  const coverage = useMemo(
    () =>
      reviewed?.blocked.size ? model?.excludeBlocked(reviewed.blocked) : model,
    [model, reviewed],
  );
  const coverageNotice =
    currentNotice ??
    (model?.review.size &&
    (!reviewed || reviewed.provisional || model.review.size !== sources.length)
      ? adjacent.loading
        ? "Checking overlapping shifts on adjacent schedules…"
        : "Coverage is provisional. Some overlapping shifts could not be checked."
      : undefined);

  if (
    entry.date !== date ||
    (model &&
      sharedMinute !== null &&
      (sharedMinute < model.start || sharedMinute >= model.end))
  ) {
    setEntry({ date, minute: sharedMinute });
  }

  const zonesByLane = useMemo(
    () =>
      new Map(model?.lanes.map((lane) => [lane.id, handoffZones(lane.bars)])),
    [model],
  );

  const axisRef = useRef<HTMLDivElement>(null);
  const [axisWidth, setAxisWidth] = useState(0);
  const hasLanes = Boolean(model && coverage && model.lanes.length > 0);
  useEffect(() => {
    const el = axisRef.current;
    if (!hasLanes || !el) return;
    const measure = () => {
      const next = Math.round(el.clientWidth);
      setAxisWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasLanes]);

  const startMin = model?.start ?? 0;
  const endMin = model?.end ?? 0;
  const ticks = useMemo(
    () =>
      endMin > startMin
        ? Array.from(
            { length: Math.ceil((endMin - startMin) / 120) },
            (_, i) => startMin + 120 * i,
          )
        : [],
    [startMin, endMin],
  );
  const axisLabels = useMemo(() => {
    const span = endMin - startMin;
    if (span <= 0) return [];
    const width = axisWidth > 0 ? axisWidth : 480;
    const hasNextDay = endMin > 24 * 60;
    const minPitch = hasNextDay ? 58 : 44;
    const step =
      [120, 240, 360, 480].find((s) => (width * s) / span >= minPitch) ?? 480;
    const candidates = Array.from(
      { length: Math.ceil(span / step) },
      (_, i) => {
        const minute = startMin + step * i;
        return { minute, text: clock(minute), priority: 0 };
      },
    );
    return placeAxisLabels(candidates, startMin, endMin, width, "start");
  }, [startMin, endMin, axisWidth]);

  if (!model || !coverage)
    return (
      <p className="notice notice-error">
        Unable to display the shift times for this day.
      </p>
    );

  const { start, end, percent, midnightPct, lanes } = model;
  const { segments } = coverage;
  const max = Math.max(1, ...segments.map((s) => s.required));
  const y = (count: number) => 94 - (count * 76) / max;

  const activeScrub =
    sharedMinute !== null
      ? Math.max(start, Math.min(end - 1, sharedMinute))
      : null;

  const currentSegment =
    activeScrub !== null
      ? segments.find((s) => s.start <= activeScrub && activeScrub < s.end)
      : undefined;

  function chooseMinute(minute: number | null) {
    onSharedMinute(minute);
  }
  function pointerMinute(plot: HTMLDivElement, x: number) {
    const rect = plot.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const raw = start + ((x - rect.left) / rect.width) * (end - start);
    return Math.max(start, Math.min(end - 15, Math.round(raw / 15) * 15));
  }
  function jumpToNow() {
    const nowMin = localMinutes();
    if (todayInRange && date !== today) onDate(today);
    const clamped = Math.max(start, Math.min(end - 1, nowMin));
    chooseMinute(clamped);
  }

  const scrubText =
    activeScrub === null
      ? null
      : `At ${clock(activeScrub)} · ${
          currentSegment
            ? `${currentSegment.validCovered}/${currentSegment.required} on duty`
            : "nobody on duty"
        }${currentSegment?.gap ? ` · ${currentSegment.gap.reason}` : ""}`;

  const firstGap = segments.find((s) => s.gap !== null);
  const wocl = woclBands(start, end);

  const activeAtScrub =
    activeScrub !== null
      ? lanes.flatMap((lane) =>
          lane.bars
            .filter((b) => b.start <= activeScrub && activeScrub < b.end)
            .map((b) => b.assignment),
        )
      : [];

  const flagged: Assignment[] = [];
  for (const lane of lanes)
    for (const { assignment } of lane.bars)
      if (isOpen(assignment) || issues?.has(assignment.id))
        flagged.push(assignment);

  const required = segments
    .map(
      (s) =>
        `${percent(s.start)},${y(s.required)} ${percent(s.end)},${y(s.required)}`,
    )
    .join(" ");

  const gapCallouts = segments
    .filter((s) => s.gap !== null && s.required > 0)
    .map((s) => ({
      s,
      center: Math.max(5, Math.min(95, percent((s.start + s.end) / 2))),
    }));

  const detected = new Set<number>();
  for (const lane of lanes) {
    for (const b of lane.bars) {
      if (b.start >= start && b.start < end) detected.add(b.start);
    }
  }
  const sortedPresets = [...detected].sort((a, b) => a - b);
  const presets =
    sortedPresets.length > 0
      ? sortedPresets.slice(0, 4).map((min) => ({ label: clock(min), min }))
      : [
          { label: "0700", min: 7 * 60 },
          { label: "1500", min: 15 * 60 },
          { label: "1900", min: 19 * 60 },
        ].filter((p) => p.min >= start && p.min < end);

  const midnight = (
    <span
      className="handoff-midnight"
      aria-hidden="true"
      style={{ left: midnightPct + "%" }}
    />
  );

  const playhead =
    activeScrub !== null ? (
      <span
        className="handoff-playhead"
        aria-hidden="true"
        style={{ left: percent(activeScrub) + "%" }}
      />
    ) : null;

  const totalTracks = lanes.reduce((sum, lane) => sum + lane.ends.length, 0);

  return (
    <div
      className="handoff-unified"
      style={{ "--handoff-tracks": Math.max(1, totalTracks) } as CSSProperties}
    >
      {/* Row 1: Mode toggle, active day, 7-day pills, and gap jump */}
      <div className="handoff-day-head">
        {modeSwitch}
        <h2>{dayTitle(date)}</h2>
        {dayStrip}
        {firstGap && (
          <button
            type="button"
            className="btn btn-sm handoff-gap-btn"
            onClick={() => chooseMinute(firstGap.start)}
          >
            Jump to gap ({clock(firstGap.start)})
          </button>
        )}
      </div>

      {/* Row 2: Unified click/drag time cursor */}
      <header className="handoff-scrubber-bar">
        <div className="handoff-scrubber-status">
          <span className="handoff-span-label">
            {clock(start)}–{clock(end)}
          </span>
          {activeScrub !== null && (
            <span
              className={`handoff-live-badge${currentSegment?.gap ? " is-gap" : " is-ok"}`}
            >
              {scrubText}
            </span>
          )}
        </div>

        <div className="handoff-scrubber-controls">
          <input
            ref={scrubber}
            type="range"
            className="handoff-scrubber-slider"
            min={start}
            max={end - 1}
            step={15}
            value={
              activeScrub ?? Math.min(end - 15, Math.max(start, 14 * 60 + 30))
            }
            aria-label="Time of day"
            aria-valuetext={scrubText ?? "The whole day"}
            onChange={(e) => chooseMinute(Number(e.target.value))}
          />
          <div className="handoff-presets">
            {todayInRange && (
              <button type="button" className="btn btn-sm" onClick={jumpToNow}>
                Now
              </button>
            )}
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                className="btn btn-sm btn-quiet"
                aria-pressed={activeScrub === p.min}
                onClick={() => {
                  if (activeScrub === p.min) chooseMinute(null);
                  else chooseMinute(p.min);
                }}
              >
                {p.label}
              </button>
            ))}
            {activeScrub !== null && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  chooseMinute(null);
                  shownDay.current?.focus();
                }}
              >
                All hours
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="handoff-main">
        {coverageNotice && (
          <p className="notice notice-warn">{coverageNotice}</p>
        )}
        {adjacent.error && (
          <LoadError
            message={adjacent.error}
            {...neighborRetry(adjacent, onReloadNeighbors)}
          />
        )}
        {(coverage.overlapsBefore || coverage.overlapsAfter) && (
          <p className="notice notice-warn">
            Someone has shifts on two days that overlap. While they overlap, the
            person counts on the earlier day only.
          </p>
        )}

        {!lanes.length ? (
          <p className="notice notice-info">No shifts on this day.</p>
        ) : (
          <div
            className="handoff-scroll"
            role="region"
            aria-label="Hourly staffing"
            tabIndex={0}
          >
            <div className="handoff-grid">
              <div className="handoff-line">
                <strong>Coverage</strong>
                <div
                  className="handoff-plot"
                  onClick={(e) => {
                    const snapped = pointerMinute(e.currentTarget, e.clientX);
                    if (snapped !== null) chooseMinute(snapped);
                  }}
                >
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    role="img"
                    aria-label="Covered staff compared with required staff"
                  >
                    <defs>
                      <pattern
                        id="shortfall"
                        patternUnits="userSpaceOnUse"
                        width="1.4"
                        height="8"
                      >
                        <rect
                          width="1.4"
                          height="8"
                          fill="var(--danger-soft)"
                        />
                        <path
                          d="M0 8L1.4 0"
                          stroke="var(--danger)"
                          strokeWidth=".24"
                        />
                      </pattern>
                    </defs>
                    {segments.map((s) => {
                      const x = percent(s.start);
                      const width = percent(s.end) - x;
                      return (
                        <g key={s.start}>
                          <rect
                            x={x}
                            width={width}
                            y={y(s.validCovered)}
                            height={94 - y(s.validCovered)}
                            fill="var(--ok-soft)"
                          />
                          <rect
                            x={x}
                            width={width}
                            y={y(s.required)}
                            height={Math.max(
                              0,
                              y(s.validCovered) - y(s.required),
                            )}
                            fill="url(#shortfall)"
                          />
                        </g>
                      );
                    })}
                    <polyline
                      points={required}
                      fill="none"
                      stroke="var(--ink)"
                      strokeWidth="2"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                  {midnight}
                  {playhead}
                  {gapCallouts.map(({ s, center }) => {
                    const missing = s.gap!.shift;
                    const label = `${clock(s.start)}–${clock(s.end)} · ${s.validCovered}/${s.required} · ${s.gap!.reason} · ${positionDescriptionWithSlot(missing)}`;
                    return (
                      <button
                        type="button"
                        key={s.start}
                        className="handoff-ratio is-gap"
                        style={{ left: center + "%" }}
                        title={label}
                        aria-label={label}
                        disabled={fixed(missing)}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelect?.(missing);
                        }}
                      >
                        {s.validCovered}/{s.required}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="handoff-line">
                <strong>Position</strong>
                <div className="handoff-axis" ref={axisRef}>
                  {periods(start, end).map((b) => (
                    <span
                      key={b.t}
                      title={b.title}
                      style={{
                        left: percent(b.t) + "%",
                        width: percent(b.next) - percent(b.t) + "%",
                      }}
                    >
                      {b.label}
                    </span>
                  ))}
                  {axisLabels.map((item) => (
                    <small
                      key={item.minute}
                      className={item.align === "end" ? "is-last" : undefined}
                      style={{ left: percent(item.minute) + "%" }}
                      title={item.text}
                    >
                      {item.text}
                    </small>
                  ))}
                  {midnight}
                  {playhead}
                </div>
              </div>

              {lanes.map((lane) => {
                const zones = zonesByLane.get(lane.id) ?? [];
                return (
                  <div className="handoff-line" key={lane.id}>
                    <strong title={positionTitle(lane.bars[0]!.assignment)}>
                      {lane.name}
                    </strong>
                    <div
                      className="handoff-lane"
                      style={{
                        height: `calc(var(--lane-height) * ${lane.ends.length})`,
                      }}
                    >
                      {ticks.map((t) => (
                        <i key={t} style={{ left: percent(t) + "%" }} />
                      ))}
                      {wocl.map((band) => (
                        <span
                          key={band.key}
                          className="handoff-wocl-band"
                          style={{
                            left: percent(band.from) + "%",
                            width: percent(band.to) - percent(band.from) + "%",
                          }}
                          title="0200–0600 circadian low-alertness window"
                          aria-hidden="true"
                        />
                      ))}
                      {midnight}
                      {zones.map((zone) => (
                        <span
                          key={zone.key}
                          className="handoff-overlap-band"
                          style={{
                            left: percent(zone.start) + "%",
                            width:
                              percent(zone.end) - percent(zone.start) + "%",
                          }}
                          title={zone.label}
                          aria-hidden="true"
                        />
                      ))}
                      {playhead}
                      {lane.bars.map(
                        ({
                          assignment: a,
                          track,
                          leftPct,
                          widthPct,
                          start: barStart,
                          end: barEnd,
                        }) => {
                          const issue = issues?.get(a.id);
                          const position = positionLabel(a);
                          const name = isOpen(a) ? "Open" : employeeLabel(a);
                          const isAtPlayhead =
                            activeScrub === null ||
                            (barStart <= activeScrub && activeScrub < barEnd);
                          const title = [
                            positionDescriptionWithSlot(a),
                            name,
                            boardShiftClock(a),
                            a.locked ? "Locked" : "",
                            a.notes,
                            ...(issue?.messages ?? []),
                          ]
                            .filter(Boolean)
                            .join(" · ");
                          return (
                            <button
                              type="button"
                              key={a.id}
                              data-shift={a.id}
                              className={[
                                "handoff-bar",
                                timeOfDayClass[timeOfDayOf(a)],
                                isOpen(a) ? "is-open" : "",
                                issue?.severity ?? "",
                                activeScrub !== null && !isAtPlayhead
                                  ? "is-scrub-dimmed"
                                  : "",
                                activeScrub !== null && isAtPlayhead
                                  ? "is-scrub-active"
                                  : "",
                              ]
                                .filter(Boolean)
                                .join(" ")}
                              style={{
                                top: `calc(var(--lane-height) * ${track} + 3px)`,
                                left: leftPct + "%",
                                width: widthPct + "%",
                              }}
                              title={title}
                              aria-label={title}
                              aria-pressed={a.id === selectedId}
                              disabled={fixed(a)}
                              onClick={() => onSelect?.(a)}
                            >
                              <strong>
                                {issue && (
                                  <span aria-hidden="true">
                                    {issue.severity === "error" ? "! " : "▲ "}
                                  </span>
                                )}
                                {position !== lane.name && (
                                  <span className="sb-captured-code">
                                    {position}
                                  </span>
                                )}
                                {name}
                                {issue && (
                                  <span className="visually-hidden">
                                    {issue.severity === "error"
                                      ? " (error)"
                                      : " (warning)"}
                                  </span>
                                )}
                                {a.locked && <LockIcon />}
                                {a.notes && <NoteIcon />}
                              </strong>
                              <small>{boardShiftClock(a)}</small>
                            </button>
                          );
                        },
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {(activeScrub !== null || flagged.length > 0 || Boolean(onNext)) && (
          <div className="handoff-active-ribbon">
            {activeScrub !== null ? (
              <>
                <span className="handoff-active-label">
                  On duty at {clock(activeScrub)}:
                </span>
                {activeAtScrub.length === 0 ? (
                  <span className="muted">
                    No shifts scheduled at this time.
                  </span>
                ) : (
                  activeAtScrub.map((assignment) => {
                    const open = isOpen(assignment);
                    return (
                      <button
                        key={assignment.id}
                        type="button"
                        className={`pill${open ? " is-warn" : ""}`}
                        title={positionTitleWithSlot(assignment)}
                        disabled={fixed(assignment)}
                        onClick={() => onSelect?.(assignment)}
                      >
                        <strong>{positionLabel(assignment)}</strong> ·{" "}
                        {open ? "Open" : employeeLabel(assignment)}
                      </button>
                    );
                  })
                )}
              </>
            ) : (
              <div className="handoff-issues">
                {flagged.map((a) => {
                  const issue = issues?.get(a.id);
                  return (
                    <button
                      type="button"
                      key={a.id}
                      title={[
                        positionTitleWithSlot(a),
                        ...(issue?.messages ?? []),
                      ].join(" · ")}
                      className={`pill issue-jump ${issue?.severity === "error" ? "is-danger" : "is-warn"}`}
                      disabled={fixed(a)}
                      onClick={() => onSelect?.(a)}
                    >
                      {positionWithSlot(a)} ·{" "}
                      {isOpen(a) ? "Open" : issue?.labels[0]}
                      {issue && issue.labels.length > 1
                        ? ` +${issue.labels.length - 1}`
                        : ""}
                    </button>
                  );
                })}
                {onNext && (
                  <button type="button" className="btn btn-sm" onClick={onNext}>
                    Next flagged shift ›
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
