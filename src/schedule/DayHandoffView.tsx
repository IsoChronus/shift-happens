import { shortWeekdays } from "../lib/calendar";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { CircadianDial, type DialSlice } from "../components/CircadianDial";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { LoadError } from "../RecordControls";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  boardShiftClock,
  employeeLabel,
  isOpen,
  positionDescription,
  positionDescriptionWithSlot,
  positionLabel,
  positionTitle,
  positionTitleWithSlot,
  positionWithSlot,
  type NeighborIndex,
} from "../lib/board";
import { handoffTimeline, onDutyAt } from "../lib/handoffTimeline";
import { dayTitle, handoffWeeks } from "../lib/handoffWeeks";
import { moveDate } from "../lib/localDate";
import {
  clockWithDay as clock,
  localMinutes,
  minutesClock,
} from "../lib/localTime";
import { PERIOD_WEEKS, type PeriodWeeks } from "../lib/periods";
import { HandoffWeeks } from "./HandoffWeeks";
import { LockIcon, NoteIcon } from "./Magnet";
import { OnDuty } from "./OnDuty";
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

/** Short overlaps between shifts that start at different times. The bars are
 * sorted by start, then end. Many shifts can share a zone, so it is listed
 * once. */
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
      if (later.start === shift.start) continue; // parallel slots, not a handoff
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

/** Keep openings visible in the pill even when there are many names. */
function transferGroup(rows: readonly Assignment[]) {
  const shown: string[] = [];
  const details: string[] = [];
  const openings = new Map<string, number>();
  let open = 0;
  for (const row of rows) {
    if (isOpen(row)) {
      const shift = `${positionDescription(positionLabel(row), positionTitle(row))}, ${boardShiftClock(row)}`;
      openings.set(shift, (openings.get(shift) ?? 0) + 1);
      open++;
    } else {
      const name = employeeLabel(row);
      if (shown.length < 2) shown.push(name);
      details.push(
        `${name} (${positionDescriptionWithSlot(row)}, ${boardShiftClock(row)})`,
      );
    }
  }
  for (const [shift, count] of openings)
    details.push(`${plural(count, "open shift")} (${shift})`);
  const more = rows.length - open - shown.length;
  if (more) shown.push(`+${more} more`);
  if (open) shown.push(open === 1 ? "Open" : `${open} open`);
  return { text: shown.join(", "), details: details.join(", "), open };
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
  clockMode: boolean;
  onClockMode: (clock: boolean, cursorDate?: string) => void;
  /** One day is shown hour by hour and not the calendar. */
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
    clockMode,
    onClockMode,
    dayOpen,
    onDayOpen,
    onDate,
  } = props;
  const inDay = dayOpen || clockMode;
  const back = useRef<HTMLButtonElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  // Minutes from the schedule day's midnight. A clock edit uses the calendar day.
  const [sharedMinute, setSharedMinute] = useState<number | null>(() =>
    clockMode ? localMinutes() : null,
  );

  // The days are new objects whenever the chosen date moves. Dates that are
  // given stay the same, and so do all the drawn days.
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
      inDay
        ? null
        : handoffWeeks(dates, assignments, positionRank, startDate, endDate),
    [inDay, dates, assignments, positionRank, startDate, endDate],
  );
  // The single day keeps a strip of the seven days around it.
  const weekDays = useMemo(() => {
    const index = days.findIndex((d) => d.date === date);
    const from = Math.max(0, Math.floor(index / 7) * 7);
    return days.slice(from, from + 7);
  }, [days, date]);

  // Both views report the same totals by schedule day, including the
  // night shifts that run into the following calendar date.
  const shownDay = useRef<HTMLButtonElement>(null);
  const byDate = useMemo(() => {
    const groups = new Map<string, DayGroup>();
    if (!inDay) return groups;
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
  }, [inDay, assignments, issues]);
  const dayStrip = inDay && (
    <div
      className="handoff-day-strip"
      role="group"
      aria-label={clockMode ? "Calendar day" : "Day"}
    >
      {weekDays.map((d) => {
        const carryOut = clockMode && d.inRange && d.date > endDate;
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
            title={
              carryOut
                ? `${dayTitle(d.date)} · Shifts carried over from the last schedule day`
                : `${dayTitle(d.date)} · ${assigned} of ${plural(rows.length, "shift")} filled${clockMode ? " for this schedule day" : ""}`
            }
            disabled={!d.inRange}
            ref={date === d.date ? shownDay : undefined}
            aria-pressed={date === d.date}
            onClick={() => onDate(d.date)}
          >
            <strong>
              {shortWeekdays[d.weekday]} {Number(d.date.slice(-2))}
            </strong>
            <span className="handoff-day-ratio">
              {carryOut ? "Carryover" : `${assigned}/${rows.length}`}
              {clockMode && !carryOut && (
                <span className="visually-hidden">
                  {" "}
                  filled for this schedule day
                </span>
              )}
              {!carryOut && problems > 0 && (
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
    </div>
  );

  // Follow a new selection once. Browsing the clock keeps its chosen time.
  const focusKey = `${props.focusRequest}:${props.selectedId}`;
  const [followed, setFollowed] = useState("");
  const minute = (sharedMinute ?? 0) % 1440;
  if (clockMode && focusKey !== followed) {
    setFollowed(focusKey);
    if (props.selectedId) {
      const selected = assignments.find((a) => a.id === props.selectedId);
      if (
        selected &&
        selected.actual_start_datetime.slice(0, 10) <= date &&
        selected.actual_end_datetime > date + "T00:00:00"
      ) {
        const at = date + "T" + minutesClock(minute) + ":00";
        const start = selected.actual_start_datetime;
        if (!onDutyAt(selected, at)) {
          setSharedMinute(
            start.slice(0, 10) < date
              ? 0
              : Number(start.slice(11, 13)) * 60 + Number(start.slice(14, 16)),
          );
        }
      }
    }
  }

  function changeMode(toClock: boolean) {
    if (toClock === clockMode) return;
    onDayOpen(true);
    if (toClock) {
      if (sharedMinute === null) {
        setSharedMinute(localMinutes());
        setFollowed("");
        onClockMode(true);
      } else {
        setFollowed(focusKey);
        onClockMode(true, sharedMinute >= 1440 ? moveDate(date, 1) : date);
      }
      return;
    }
    // During a handoff, prefer the selected shift if it is still active.
    // Otherwise keep a +1d choice or follow the only day covering this time.
    const previous = moveDate(date, -1);
    const at = date + "T" + minutesClock(minute) + ":00";
    const selected =
      props.selectedId &&
      assignments.find((a) => a.id === props.selectedId && onDutyAt(a, at));
    const covers = (day: string) =>
      byDate.get(day)?.rows.some((a) => onDutyAt(a, at));
    const usePrevious =
      previous &&
      previous >= startDate &&
      previous <= endDate &&
      (date > endDate ||
        (selected
          ? selected.schedule_date === previous
          : (sharedMinute ?? 0) >= 1440 ||
            (!covers(date) && covers(previous))));
    onClockMode(false, usePrevious ? previous : date);
    setSharedMinute(minute + (usePrevious ? 1440 : 0));
  }

  const openDay = useCallback(
    (day: string) => {
      onDate(day);
      onDayOpen(true);
      focusAfterRender(() => back.current);
    },
    [onDate, onDayOpen, focusAfterRender],
  );
  function showWeeks() {
    onDayOpen(false);
    if (clockMode) onClockMode(false);
    // The day can be the morning after the last one, or a neighboring
    // schedule's. Its heading is then missing or disabled.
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
  return (
    <div className={`handoff-shell${inDay ? "" : " is-weeks"}`} ref={shell}>
      {inDay && (
        <div className="handoff-day-head">
          <button type="button" className="btn" ref={back} onClick={showWeeks}>
            ‹ Back to {shownWeeks === 1 ? "the week" : "the weeks"}
          </button>
          <h2>{dayTitle(date)}</h2>
          <div className="segmented" role="group" aria-label="Show the day as">
            <button
              type="button"
              aria-pressed={!clockMode}
              onClick={() => changeMode(false)}
            >
              Hour by hour
            </button>
            <button
              type="button"
              aria-pressed={clockMode}
              onClick={() => changeMode(true)}
            >
              On duty
            </button>
          </div>
        </div>
      )}
      {/* Always mounted so prior-schedule choice persists, but queries only run when clockMode is active. */}
      <OnDuty
        {...props}
        dayStrip={dayStrip}
        minute={minute}
        onSharedMinute={setSharedMinute}
      />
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
      {inDay && !clockMode && (
        <OperationalDay
          {...props}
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
  dayStrip,
  shownDay,
  byDate,
  date,
  issues,
  coverageNotice: currentNotice,
  selectedId,
  onSelect,
  onNext,
  sharedMinute,
  onSharedMinute,
}: HandoffProps & {
  dayStrip: ReactNode;
  shownDay: RefObject<HTMLButtonElement | null>;
  byDate: ReadonlyMap<string, DayGroup>;
  sharedMinute: number | null;
  onSharedMinute: (minute: number | null) => void;
}) {
  const fixed = (a: Assignment) => !onSelect || a.schedule_id !== scheduleId;
  const [hoverMinute, setHoverMinute] = useState<number | null>(null);
  const [scrubPinned, setScrubPinned] = useState(false);
  const scrubber = useRef<HTMLInputElement>(null);
  const [showAllTransfers, setShowAllTransfers] = useState(false);
  const [showDial, setShowDial] = useState(false);
  const scrubMinute = hoverMinute ?? sharedMinute;
  // Include the chosen time on entry to each day, then keep the axis
  // still while the slider moves. A hover only belongs to the old chart.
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
  // Moving the playhead renders this view again, but the zones stay the same.
  // Removing a shift can shorten this day's chart around a chosen time.
  if (
    entry.date !== date ||
    (model &&
      sharedMinute !== null &&
      (sharedMinute < model.start || sharedMinute >= model.end))
  ) {
    setEntry({ date, minute: sharedMinute });
    setHoverMinute(null);
  }

  const zonesByLane = useMemo(
    () =>
      new Map(model?.lanes.map((lane) => [lane.id, handoffZones(lane.bars)])),
    [model],
  );

  const dialSlices = useMemo<readonly DialSlice[]>(() => {
    if (!showDial || !model) return [];
    // Each interval belongs to exactly one position lane.
    return model.lanes.flatMap(({ bars }) =>
      bars.map(({ assignment, start, end }) => {
        const open = isOpen(assignment);
        const position = positionWithSlot(assignment);
        const full = positionTitleWithSlot(assignment);
        // The dial shows the label in its center. Keep the compact code there
        // and expand it in the arc's tooltip without repeating the slot.
        const subtitle = open
          ? position === full
            ? ""
            : positionTitle(assignment)
          : positionDescriptionWithSlot(assignment);
        return {
          id: assignment.id,
          label: open ? `Open ${position}` : employeeLabel(assignment),
          startMin: start,
          endMin: end,
          category: timeOfDayOf(assignment),
          paidMinutes: assignment.shift_paid_minutes_snapshot,
          selected: assignment.id === selectedId,
          open,
          ...(subtitle && { subtitle }),
        };
      }),
    );
  }, [model, selectedId, showDial]);

  const allTransfers = useMemo(() => {
    const list: {
      key: string;
      at: number;
      label: string;
      summary: string;
      open: boolean;
    }[] = [];
    for (const lane of model?.lanes ?? []) {
      const groups = new Map<
        number,
        { from: Assignment[]; to: Assignment[] }
      >();
      // Bars already arrive in start order. Find the first later shift
      // starting between 90 minutes before and 30 minutes after this end.
      for (const [index, outgoing] of lane.bars.entries()) {
        let first = index + 1;
        let last = lane.bars.length;
        while (first < last) {
          const mid = Math.floor((first + last) / 2);
          const at = lane.bars[mid]!.start;
          if (at === outgoing.start || at < outgoing.end - 90) first = mid + 1;
          else last = mid;
        }
        const incoming = lane.bars[first];
        if (!incoming || incoming.start > outgoing.end + 30) continue;
        const group = groups.get(incoming.start);
        if (group) group.from.push(outgoing.assignment);
        else
          groups.set(incoming.start, { from: [outgoing.assignment], to: [] });
      }
      // Collect all simultaneous arrivals once, even if many shifts leave.
      if (!groups.size) continue;
      for (const bar of lane.bars)
        groups.get(bar.start)?.to.push(bar.assignment);
      for (const [at, group] of groups) {
        const from = transferGroup(group.from);
        const to = transferGroup(group.to);
        list.push({
          key: `${lane.id}:${at}`,
          at,
          label: `${lane.name}: ${from.text} → ${to.text}`,
          summary: `Jump to the ${clock(at)} handoff for ${lane.name} from ${from.details} to ${to.details}.`,
          open: from.open + to.open > 0,
        });
      }
    }
    return list.sort((a, b) => a.at - b.at);
  }, [model]);
  const transfers = showAllTransfers ? allTransfers : allTransfers.slice(0, 6);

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

  // Clamp scrubber to the active operational day span when active.
  const activeScrub =
    scrubMinute !== null
      ? Math.max(start, Math.min(end - 1, scrubMinute))
      : null;

  const currentSegment =
    activeScrub !== null
      ? segments.find((s) => s.start <= activeScrub && activeScrub < s.end)
      : undefined;

  function chooseMinute(minute: number | null) {
    setHoverMinute(null);
    onSharedMinute(minute);
  }
  function pointerMinute(plot: HTMLDivElement, x: number) {
    const rect = plot.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const raw = start + ((x - rect.left) / rect.width) * (end - start);
    return Math.max(start, Math.min(end - 15, Math.round(raw / 15) * 15));
  }
  function showAllHours() {
    setScrubPinned(false);
    chooseMinute(null);
  }

  // Hovering the timeline moves the playhead, so this text is shown, not
  // announced. The slider carries it for keyboard and screen reader users.
  const scrubText =
    activeScrub === null
      ? null
      : `At ${clock(activeScrub)} · ${
          currentSegment
            ? `${currentSegment.validCovered}/${currentSegment.required} on duty`
            : "nobody on duty"
        }${currentSegment?.gap ? ` · ${currentSegment.gap.reason}` : ""}`;

  const firstGap = segments.find((s) => s.gap !== null);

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

  const ticks = Array.from(
    { length: Math.ceil((end - start) / 120) },
    (_, i) => start + 120 * i,
  );
  const required = segments
    .map(
      (s) =>
        `${percent(s.start)},${y(s.required)} ${percent(s.end)},${y(s.required)}`,
    )
    .join(" ");

  // Show only shortfall callouts on the curve (eliminates cluttered staggered ratio badges).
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
      if (b.end > start && b.end < end) detected.add(b.end);
    }
  }
  for (const seg of segments) {
    if (seg.gap && seg.start >= start && seg.start < end) {
      detected.add(seg.start);
    }
  }
  const sortedPresets = [...detected].sort((a, b) => a - b);
  const presets =
    sortedPresets.length > 0
      ? sortedPresets.slice(0, 6).map((min) => ({
          label: clock(min),
          min,
          hasGap: segments.some(
            (seg) => seg.gap !== null && seg.start <= min && min < seg.end,
          ),
        }))
      : [
          { label: "0700", min: 7 * 60, hasGap: false },
          { label: "1500", min: 15 * 60, hasGap: false },
          { label: "1900", min: 19 * 60, hasGap: false },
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

  return (
    <div className="handoff-unified">
      {dayStrip}

      <div className="handoff-main">
        {/* Live 24h Interactive Scrubber Header */}
        <header className="handoff-scrubber-bar">
          <div className="handoff-scrubber-status">
            <h3>
              {clock(start)}–{clock(end)}
            </h3>
            {activeScrub !== null ? (
              <span className="cluster" style={{ gap: 6 }}>
                <span
                  className={`handoff-live-badge${currentSegment?.gap ? " is-gap" : " is-ok"}`}
                >
                  {scrubText}
                </span>
                {scrubPinned && (
                  <button
                    type="button"
                    className="pill is-selected"
                    title="Unpin time cursor so moving over the chart scrubs again"
                    onClick={() => {
                      setScrubPinned(false);
                      scrubber.current?.focus();
                    }}
                  >
                    Pinned · Unpin
                  </button>
                )}
              </span>
            ) : (
              <span className="handoff-legend-inline">
                Required ━　<b>Covered</b>　<em>▧ Shortfall</em>　⇄ Handoff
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
              step={1}
              value={
                activeScrub ?? Math.min(end - 15, Math.max(start, 14 * 60 + 30))
              }
              aria-label="Time of day"
              aria-valuetext={scrubText ?? "The whole day"}
              onChange={(e) => chooseMinute(Number(e.target.value))}
            />
            <div className="handoff-presets">
              {presets.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className="btn btn-sm btn-quiet"
                  aria-pressed={activeScrub === p.min}
                  onClick={() => {
                    if (activeScrub === p.min) showAllHours();
                    else chooseMinute(p.min);
                  }}
                >
                  {p.label}
                </button>
              ))}
              {firstGap && (
                <button
                  type="button"
                  className="btn btn-sm handoff-gap-btn"
                  onClick={() => chooseMinute(firstGap.start)}
                >
                  Jump to gap ({clock(firstGap.start)})
                </button>
              )}
              {activeScrub !== null && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    showAllHours();
                    // This button goes away with the chosen time.
                    shownDay.current?.focus();
                  }}
                >
                  All hours
                </button>
              )}
              <button
                type="button"
                className={`btn btn-sm${showDial ? " btn-primary" : " btn-quiet"}`}
                aria-pressed={showDial}
                onClick={() => setShowDial((v) => !v)}
              >
                24h dial
              </button>
            </div>
          </div>
        </header>

        {allTransfers.length > 0 && (
          <details className="handoff-transfers-fold">
            <summary>
              Handoffs ({allTransfers.length})
              {allTransfers.some((tr) => tr.open) && (
                <span className="tag tag-warn">has open</span>
              )}
            </summary>
            <div
              className="handoff-transfers"
              role="region"
              aria-label="Shift handoff transfers"
            >
              {transfers.map((tr) => (
                <button
                  key={tr.key}
                  type="button"
                  className={`pill handoff-transfer-pill${tr.open ? " is-warn" : ""}`}
                  aria-pressed={activeScrub === tr.at}
                  aria-label={tr.summary}
                  title={tr.summary}
                  onClick={() => {
                    chooseMinute(tr.at);
                    setScrubPinned(true);
                  }}
                >
                  <b>{clock(tr.at)}</b> <span>{tr.label}</span>
                </button>
              ))}
              {allTransfers.length > 6 && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  onClick={() => setShowAllTransfers((v) => !v)}
                >
                  {showAllTransfers
                    ? "Show fewer"
                    : `+${allTransfers.length - 6} more`}
                </button>
              )}
            </div>
          </details>
        )}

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
        <div
          className={`handoff-body-grid${showDial && dialSlices.length > 0 ? " has-dial" : ""}`}
        >
          <div className="handoff-lanes-col">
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
                      style={{ cursor: "ew-resize" }}
                      onMouseMove={(e) => {
                        if (scrubPinned) return;
                        setHoverMinute(
                          pointerMinute(e.currentTarget, e.clientX),
                        );
                      }}
                      onMouseLeave={() => {
                        if (!scrubPinned) setHoverMinute(null);
                      }}
                      onClick={(e) => {
                        const snapped = pointerMinute(
                          e.currentTarget,
                          e.clientX,
                        );
                        if (snapped === null) return;
                        chooseMinute(snapped);
                        setScrubPinned((p) => !p);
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
                              // Opening the shift must not also pin the plot.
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
                    <div className="handoff-axis">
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
                      {ticks.map((t) => {
                        const label = clock(t);
                        return (
                          <small
                            key={t}
                            style={{ left: percent(t) + "%" }}
                            title={label}
                          >
                            {label.slice(0, 2)}
                            {label.slice(4)}
                          </small>
                        );
                      })}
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
                            >
                              <span className="handoff-overlap-glyph">⇄</span>
                            </span>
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
                              const name = isOpen(a)
                                ? "Open"
                                : employeeLabel(a);
                              const isAtPlayhead =
                                activeScrub === null ||
                                (barStart <= activeScrub &&
                                  activeScrub < barEnd);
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
                                        {issue.severity === "error"
                                          ? "! "
                                          : "▲ "}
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
          </div>
          {showDial && dialSlices.length > 0 && (
            <aside className="handoff-dial-col" aria-label="24-hour clock ring">
              <CircadianDial
                slices={dialSlices}
                title={`24-hour ring · ${dayTitle(date)}`}
                activeMinute={activeScrub}
                coverageSummary={
                  firstGap
                    ? `Gap at ${clock(firstGap.start)}. Click an arc to inspect.`
                    : "All required hours covered. Band marks 0200–0600 low alertness."
                }
                onSelect={(id) => {
                  const match = byDate
                    .get(date)
                    ?.rows.find((row) => row.id === id);
                  if (match && !fixed(match)) onSelect?.(match);
                }}
              />
            </aside>
          )}
        </div>

        {/* Live On-Duty Staff Ribbon when Scrubbing */}
        {activeScrub !== null && (
          <div className="handoff-active-ribbon">
            <span className="handoff-active-label">
              On duty at {clock(activeScrub)}:
            </span>
            {activeAtScrub.length === 0 ? (
              <span className="muted">No shifts scheduled at this time.</span>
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
          </div>
        )}

        <div className="handoff-issues">
          {!coverageNotice && !flagged.length && (
            <span className="muted">No shift issues reported</span>
          )}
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
                {positionWithSlot(a)} · {isOpen(a) ? "Open" : issue?.labels[0]}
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
      </div>
    </div>
  );
}
