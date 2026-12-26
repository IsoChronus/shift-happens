import { useMemo, useState } from "react";
import { useLocalToday } from "../hooks/useLocalToday";
import { assignmentsInRange } from "../lib/board";
import type { Weekday } from "../lib/ipc";
import {
  addLocalDays,
  moveDate,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
  windowDate,
} from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import { weekdayOffset } from "../lib/calendar";
import { anchoredTwoWeekRange } from "../lib/schedulingPolicy";

import type { PeriodWeeks } from "../lib/periods";
import {
  boardWeekStart,
  boardWeeks,
  turnedPage,
  type NeighborSchedules,
  type NeighborSide,
} from "./boardWeeks";
import type { BoardView, BoardHorizon } from "./useBoardPreferences";

export interface BoardDay {
  date: string;
  weekday: number;
  inRange: boolean;
  startsWeek: boolean;
  /**
   * The 1W picker's number for the first schedule day in this 7-day column,
   * null when the column has none.
   */
  week: number | null;
  /** Which neighboring schedule covers a day outside the open one. Always
   * null in the classic layout, which shows the open schedule alone. */
  side: NeighborSide | null;
}

export function useBoardNavigation({
  assignments,
  startDate,
  endDate,
  view,
  horizon,
  effectiveWorkweekStart,
  twoWeekAnchorDate,
  selectedId,
  focusRequest,
  focusShift,
  previewAnchor,
  previewKey,
  stripWeeks,
  neighbors,
}: {
  assignments: readonly Assignment[];
  startDate: string;
  endDate: string;
  view: BoardView;
  horizon: BoardHorizon;
  effectiveWorkweekStart: Weekday;
  twoWeekAnchorDate: string | null;
  selectedId: string;
  focusRequest: number;
  focusShift: Assignment | undefined;
  previewAnchor: string | undefined;
  /** Stable identifier for the previewed target (e.g. shift id) so hovering
   * off and back onto candidates for the same shift keeps manual week paging. */
  previewKey?: string | undefined;
  /** The new layout's length, whose strip can lead into the neighboring
   * schedules. Null for the classic layout's numbered pages. */
  stripWeeks: PeriodWeeks | null;
  neighbors: NeighborSchedules;
}) {
  const today = useLocalToday();

  const horizonDays =
    view === "handoff" || horizon === "1w"
      ? 7
      : horizon === "2w"
        ? 14
        : horizon === "4w"
          ? 28
          : 42;

  const [clockMode, setClockMode] = useState(false);
  /** Whether Handoff shows one day and not the calendar of all shifts. */
  const [dayOpen, setDayOpen] = useState(false);
  // A day left open closes when Handoff is left. On duty stays chosen.
  if (view !== "handoff" && dayOpen) setDayOpen(false);
  const focusDate = focusShift?.schedule_date;
  const [anchor, setAnchor] = useState(() =>
    focusDate && focusDate >= startDate && focusDate <= endDate
      ? focusDate
      : today >= startDate && today <= endDate
        ? today
        : startDate,
  );
  const onClock = view === "handoff" && clockMode;
  const visibleEnd = useMemo(() => {
    if (!onClock) return endDate;
    const tomorrow = moveDate(endDate, 1);
    // A +1d cursor can be in an empty part of the timeline. Keep its
    // calendar date even when no shift carries over from the final day.
    if (anchor === tomorrow) return anchor;
    // Final-day shifts can start or finish tomorrow. Midnight ends are exclusive.
    return tomorrow &&
      assignmentsInRange(assignments, endDate, endDate).some(
        (a) => a.actual_end_datetime > tomorrow + "T00:00:00",
      )
      ? tomorrow
      : endDate;
  }, [assignments, endDate, onClock, anchor]);

  const range = useMemo(() => {
    const start = parseLocalDate(startDate);
    const end = parseLocalDate(visibleEnd);
    if (!start.ok || !end.ok) return null;

    const back = weekdayOffset(start.value, effectiveWorkweekStart);
    let originDate = start.value;
    if (horizonDays === 7) {
      const shifted = addLocalDays(start.value, -back);
      if (shifted.ok) originDate = shifted.value;
    } else {
      const tw = anchoredTwoWeekRange(
        startDate,
        twoWeekAnchorDate,
        effectiveWorkweekStart,
      );
      if (tw) {
        const parsedTw = parseLocalDate(tw.start);
        if (parsedTw.ok) originDate = parsedTw.value;
      }
    }

    const origin = localDateOrdinal(originDate);
    const firstDay = localDateOrdinal(start.value);
    const lastDay = localDateOrdinal(end.value);
    const span = lastDay - origin;
    if (span < 0) return null;
    const totalDays = lastDay - firstDay + 1;
    const pages = Math.max(1, Math.floor(span / horizonDays) + 1);
    return {
      origin,
      originDate,
      firstDay,
      lastDay,
      firstWeek: firstDay - back,
      pages,
      totalDays,
      start: startDate,
      end: visibleEnd,
    };
  }, [
    startDate,
    visibleEnd,
    horizonDays,
    effectiveWorkweekStart,
    twoWeekAnchorDate,
  ]);

  const pageOf = (date: string | null | undefined) => {
    if (!range || !date) return null;
    const parsed = parseLocalDate(date);
    if (!parsed.ok) return null;
    const offset = localDateOrdinal(parsed.value) - range.origin;
    const p = Math.floor(offset / horizonDays);
    return p >= 0 && p < range.pages ? p : null;
  };

  // Moving within a week shouldn't rebuild the visible weeks and all their rows.
  const parsedAnchor = parseLocalDate(anchor);
  const anchorWeek =
    stripWeeks !== null && parsedAnchor.ok
      ? windowDate(
          anchor,
          -weekdayOffset(
            parsedAnchor.value,
            boardWeekStart(
              stripWeeks,
              effectiveWorkweekStart,
              twoWeekAnchorDate,
            ),
          ),
        )
      : anchor;
  const strip = useMemo(
    () =>
      stripWeeks === null
        ? null
        : boardWeeks({
            start: startDate,
            end: visibleEnd,
            weekStart: effectiveWorkweekStart,
            payPeriodStart: twoWeekAnchorDate,
            weeks: stripWeeks,
            anchor: anchorWeek,
            neighbors,
          }),
    [
      stripWeeks,
      startDate,
      visibleEnd,
      effectiveWorkweekStart,
      twoWeekAnchorDate,
      anchorWeek,
      neighbors,
    ],
  );
  if (strip === null || !strip.reached) {
    if (anchor > visibleEnd) setAnchor(visibleEnd);
    else if (anchor < startDate) setAnchor(startDate);
  }
  // Changing between the operational day and the clock can change the
  // selected shift's date. Don't follow it again on manual date navigation.
  const focusKey = `${focusRequest}:${selectedId}:${focusDate}`;
  const [wasOnClock, setWasOnClock] = useState(onClock);
  const [followed, setFollowed] = useState(focusKey);
  function changeClockMode(next: boolean, cursorDate?: string) {
    setClockMode(next);
    if (cursorDate) {
      // The handoff cursor already translated the date. Following the
      // inspector again here could move it a second time.
      setWasOnClock(next);
      setAnchor(cursorDate);
    }
  }
  if (focusKey !== followed || onClock !== wasOnClock) {
    setWasOnClock(onClock);
    setFollowed(focusKey);
    // A mode switch should translate the selected shift's day only when
    // the manager is still viewing that day. Preserve manual navigation.
    const onSelectedDay = wasOnClock
      ? focusShift &&
        focusShift.actual_start_datetime.slice(0, 10) <= anchor &&
        focusShift.actual_end_datetime > anchor + "T00:00:00"
      : anchor === focusDate;
    if (
      (focusKey !== followed || onSelectedDay) &&
      focusShift &&
      focusDate &&
      focusDate >= startDate &&
      focusDate <= endDate
    ) {
      if (onClock) {
        // Follow the actual interval, which can start on the next civil day.
        // Stay on a carry-in's day when the shift is already on this clock.
        const start = focusShift.actual_start_datetime.slice(0, 10);
        if (
          start <= visibleEnd &&
          (start > anchor ||
            focusShift.actual_end_datetime <= anchor + "T00:00:00")
        ) {
          setAnchor(start);
        }
      } else setAnchor(focusDate);
    }
  }

  const previewIdentity = previewAnchor
    ? `${previewKey ?? ""}|${previewAnchor}`
    : "";
  const [followedPreview, setFollowedPreview] = useState(previewIdentity);
  if (previewIdentity && previewIdentity !== followedPreview) {
    setFollowedPreview(previewIdentity);
    setAnchor(previewAnchor!);
  } else if (!previewKey && !previewAnchor && followedPreview) {
    setFollowedPreview("");
  }
  const shownPage = strip
    ? strip.from
    : range
      ? Math.min(Math.max(pageOf(anchor) ?? 0, 0), range.pages - 1)
      : 0;

  const jumpToPage = (pageIndex: number) => {
    if (!range) return;
    const clamped = Math.min(Math.max(pageIndex, 0), range.pages - 1);
    const value = addLocalDays(range.originDate, clamped * horizonDays);
    if (value.ok) {
      const iso = formatLocalDate(value.value);
      setAnchor(iso < range.start ? range.start : iso);
    }
  };
  /** Opens the week that starts on this date. */
  const showWeek = (first: string) =>
    setAnchor(
      first < startDate && moveDate(first, 6) >= startDate ? startDate : first,
    );
  const movePage = (step: number) => {
    if (!strip) {
      const target = shownPage + step;
      // Past either end, stay on the week the Focus layout shows.
      if (range && target >= 0 && target < range.pages) jumpToPage(target);
      return;
    }
    const first = turnedPage(strip, step);
    if (first) showWeek(first);
  };

  const todayInRange = today >= startDate && today <= visibleEnd;

  const days = useMemo(() => {
    if (strip) return strip.days;
    if (!range) return [];
    const result: BoardDay[] = [];
    // The 1W picker and the wall grid count workweeks from the one that holds
    // the first day. Longer views start at the pay period, which Rules lets
    // start on another weekday, so a column takes the number of the workweek
    // that holds its first schedule day, the week that zooming into it opens.
    let week: number | null = null;
    for (let d = 0; d < horizonDays; d += 1) {
      const value = addLocalDays(range.originDate, shownPage * horizonDays + d);
      if (!value.ok) continue;
      const date = formatLocalDate(value.value);
      if (d % 7 === 0) {
        const first = localDateOrdinal(value.value);
        const firstShown = Math.max(first, range.firstDay);
        week =
          first + 6 >= range.firstDay && first <= range.lastDay
            ? Math.floor((firstShown - range.firstWeek) / 7) + 1
            : null;
      }
      result.push({
        date,
        weekday: localWeekday(value.value),
        startsWeek: d > 0 && d % 7 === 0,
        week,
        inRange: date >= range.start && date <= range.end,
        side: null,
      });
    }
    return result;
  }, [strip, range, shownPage, horizonDays]);

  const firstVisible = days.find((d) => d.inRange)?.date;
  const lastVisible = days.filter((d) => d.inRange).at(-1)?.date;
  const handoffAssignments = useMemo(() => {
    if (view !== "handoff" || !firstVisible || !lastVisible) return [];
    // Coverage can spill into the next calendar day. Include both sides
    // of a week boundary when checking for operational-day double bookings.
    const first = moveDate(firstVisible, -1) || firstVisible;
    const last = onClock
      ? lastVisible
      : moveDate(lastVisible, 1) || lastVisible;
    return assignmentsInRange(assignments, first, last);
  }, [view, assignments, firstVisible, lastVisible, onClock]);

  return {
    today,
    todayInRange,
    range,
    shownPage,
    jumpToPage,
    movePage,
    anchor,
    setAnchor,
    strip,
    showWeek,
    clockMode,
    setClockMode: changeClockMode,
    dayOpen,
    setDayOpen,
    days,
    firstVisible,
    lastVisible,
    handoffAssignments,
  };
}
