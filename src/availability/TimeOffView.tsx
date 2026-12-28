import { appendToGroup } from "../lib/grouping";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useLocation } from "react-router";
import { AlertTriangleIcon } from "../components/icons";
import { ModalDialog } from "../components/ModalDialog";
import { PeriodSwitch } from "../components/PeriodSwitch";
import {
  WeekTiles,
  type WeekTick,
  type WeekTile,
} from "../components/WeekTiles";
import { useStableHandler } from "../schedule/useStableHandler";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { firstShiftHref, shiftsSentence } from "../inbox/requestText";
import { useRequestChecks } from "../inbox/useRequestChecks";
import {
  useRequestDecisions,
  type RequestRow,
} from "../inbox/useRequestDecisions";
import { daysBetween, dayText, longDay } from "../inbox/words";
import { useAnnouncement } from "../lib/announce";
import {
  affectedShifts,
  archiveEntry,
  entryData,
  saveEntry,
  updatePto,
  type Entry,
  type PtoEntry,
} from "../lib/availabilityPto";
import { dateSpanLabel } from "../lib/board";
import type { Employee } from "../lib/employees";
import { moveDate } from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import { isActive } from "../lib/records";
import { scrollIntoViewGently } from "../lib/reveal";
import {
  needsScheduleReload,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { plural } from "../lib/text";
import { Confirmation, LoadError, RecordFeedback } from "../RecordControls";
import { AddChooser } from "./AddChooser";
import { AnswerBar } from "./AnswerBar";
import { EntryEditor } from "./EntryEditor";
import { draftOf, entryKinds, type EntryKind } from "./entryKinds";
import {
  absenceOverlap,
  approvalOverlap,
  approvedWindows,
  entryPeriod,
  overlappingEntries,
  overlappingRequestIds,
  ownTimeOffConflict,
  requestBounds,
  touches,
} from "./intervalPreview";
import { RequestList, type Answer } from "./RequestList";
import {
  awayWindows,
  requestConflicts,
  requestDates,
  requestEffect,
  type Surroundings,
} from "./requestEffect";
import { usePtoApprovalGuard } from "./usePtoApprovalGuard";
import {
  barsByPerson,
  nightStaffAway,
  peopleByDay,
  withAnswers,
  type NightHours,
} from "./timeOffBars";
import {
  TimeOffCalendar,
  type CalendarDay,
  type CalendarTarget,
} from "./TimeOffCalendar";
import {
  daysFrom,
  scheduleByDate,
  type Home,
  type WeekWindow,
} from "./timeOffWeeks";
import { useEntryEditor } from "./useEntryEditor";
import {
  LAST_DAY,
  useEntriesBetween,
  useRequests,
  useShifts,
  useStripShifts,
} from "./useTimeOffData";

function useAnsweredEntries(
  data: ReturnType<typeof useEntriesBetween>["data"],
  answers: readonly PtoEntry[],
) {
  return useMemo(
    () => data && [...data.availability, ...withAnswers(data.pto, answers)],
    [data, answers],
  );
}

/** The shifts of the schedule that owns each date, by date and by person. */
function indexShifts(
  loaded: ReadonlyMap<string, readonly Assignment[]> | null,
  owners: ReadonlyMap<string, Schedule>,
) {
  const openByDate = new Map<string, Assignment[]>();
  const byPerson = new Map<string, Map<string, Assignment[]>>();
  const nightHours: NightHours = new Map();
  for (const [plan, shifts] of loaded ?? [])
    for (const shift of shifts) {
      const { schedule_date: date, assigned_employee_id: person } = shift;
      if (owners.get(date)?.id !== plan) continue;
      if (shift.shift_night_snapshot) {
        // Multiple slots can share an interval. Wednesday's midnight shift
        // belongs to Wednesday but starts early on Thursday.
        const intervals = nightHours.get(date) ?? new Map<string, Assignment>();
        intervals.set(
          shift.actual_start_datetime + shift.actual_end_datetime,
          shift,
        );
        nightHours.set(date, intervals);
      }
      if (!person || shift.open_shift) {
        appendToGroup(openByDate, date, shift);
        continue;
      }
      const own = byPerson.get(person) ?? new Map<string, Assignment[]>();
      appendToGroup(own, date, shift);
      byPerson.set(person, own);
    }
  return { openByDate, byPerson, nightHours };
}

/** The calendar with everyone's time off, and the requests beside it. */
export function TimeOffView({
  today,
  home,
  schedules,
  schedulesKnown,
  reloadSchedules,
  view,
  staff,
  visible,
  highlightedId,
  link,
  onClearPrefill,
  search,
  onSearch,
  onWeeks,
  onWeek,
  onPage,
  onShow,
  onShowAll,
  addRequest,
  onAddHandled,
  onBusyChange,
}: {
  today: string;
  home: Home;
  /** Saved schedules in calendar preference order. */
  schedules: readonly Schedule[];
  /** False until their current revisions are known. */
  schedulesKnown: boolean;
  reloadSchedules: () => void;
  view: WeekWindow;
  /** Everyone on file. The totals count the active ones. */
  staff: readonly Employee[];
  /** The rows of the calendar. */
  visible: readonly Employee[];
  highlightedId: string | null;
  /** The day an address points at. Each one is followed once. */
  link: CalendarTarget | null;
  onClearPrefill: () => void;
  search: string;
  onSearch: (value: string) => void;
  onWeeks: (weeks: PeriodWeeks) => void;
  onWeek: (date: string) => void;
  /** Earlier or later weeks than the tiles show. */
  onPage: (direction: -1 | 1) => void;
  /** Makes sure a person has a row, and goes to a date unless it is null. */
  onShow: (employeeId: string, date: string | null) => void;
  /** Clears the search and filter. */
  onShowAll: () => void;
  addRequest?: { id: number; kind: EntryKind } | null | undefined;
  onAddHandled?: (() => void) | undefined;
  onBusyChange?: ((busy: boolean) => void) | undefined;
}) {
  const table = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const listTitle = useRef<HTMLHeadingElement>(null);
  const focusAfter = useFocusAfterRender();

  const names = useMemo(
    () => new Map(staff.filter(isActive).map((e) => [e.id, e.display_name])),
    [staff],
  );
  const requests = useRequests(names);
  const { pending } = requests;
  const decisions = useRequestDecisions(pending, "page");
  const { rows } = decisions;
  const { checkFor, beginMoveCheck, recheck, failed, retryFailed } =
    useRequestChecks(rows);
  const answers = useMemo(() => rows.map((row) => row.entry), [rows]);
  const unanswered = useMemo(
    () =>
      rows.flatMap((row) => (row.status === "requested" ? [row.entry] : [])),
    [rows],
  );

  // The tiles always include the days below them.
  const strip = useMemo(
    () => daysFrom(view.tilesStart, view.tiles * 7),
    [view.tilesStart, view.tiles],
  );
  const stripDates = useMemo(() => strip.map((day) => day.date), [strip]);
  const lastDate = stripDates.at(-1) ?? "";
  const firstDate = stripDates[0] ?? "";
  // Include the morning after the last night.
  const through = moveDate(lastDate, 1) || lastDate;
  const saved = useEntriesBetween(
    { start_date: firstDate, end_date: through },
    true,
  );
  const entries = useAnsweredEntries(saved.data, answers);
  // Each card keeps its own Undo. Keep those dates in the same read while
  // other requests are pending so decisions don't reload unchanged shifts.
  const span = useMemo(
    () => requestBounds(unanswered.length ? answers : [], true),
    [answers, unanswered.length],
  );
  // The calendar copy already includes all absences within these dates.
  const inStrip =
    !span.start_date ||
    (span.start_date >= firstDate && span.end_date <= through);
  const outside = useEntriesBetween(inStrip ? null : span, false);
  const around = inStrip ? saved : outside;
  const outsideEntries = useAnsweredEntries(outside.data, answers);

  const datesByRequest = useMemo(
    () => new Map(answers.map((entry) => [entry.id, requestDates(entry)])),
    [answers],
  );
  // A decision can replace request rows without changing the dates needed.
  // Keep the schedule map and calendar days stable for unaffected staff.
  const wanted = useMemo(() => {
    const dates = new Set(stripDates);
    for (const requested of datesByRequest.values()) {
      const prior = requested[0] && moveDate(requested[0], -1);
      if (prior) dates.add(prior);
      for (const date of requested) dates.add(date);
    }
    return [...dates].sort().join(",");
  }, [stripDates, datesByRequest]);
  const owners = useMemo(
    () => scheduleByDate(wanted ? wanted.split(",") : [], schedules),
    [wanted, schedules],
  );
  const loadedShifts = useShifts(owners);
  const shifts = schedulesKnown ? loadedShifts.currentData : null;
  function retryShifts() {
    if (needsScheduleReload(loadedShifts.errorCode)) {
      // The same expected revision would fail again. Refresh the request
      // impacts too, since an assignment may have changed.
      recheck();
      reloadSchedules();
    } else loadedShifts.reload();
  }
  const {
    openByDate,
    byPerson,
    nightHours: indexedNights,
  } = useMemo(() => indexShifts(shifts, owners), [shifts, owners]);
  const nightHours =
    schedulesKnown && (!owners.size || shifts) ? indexedNights : null;
  const openShiftsOn = useCallback<Surroundings["openShiftsOn"]>(
    (date) => {
      const plan = owners.get(date);
      if (!plan) return schedulesKnown ? "none" : null;
      return shifts?.has(plan.id) ? (openByDate.get(date) ?? []) : null;
    },
    [owners, schedulesKnown, shifts, openByDate],
  );

  const nightStaff = useMemo(
    () =>
      new Set(
        staff
          .filter((e) => isActive(e) && e.can_work_night_shift)
          .map((e) => e.id),
      ),
    [staff],
  );
  // When all requests are on this strip, the calendar and request cards
  // share the same absence intervals.
  const stripStaff = rows.length ? names : null;
  const stripWindows = useMemo(
    () =>
      entries && (stripStaff || nightStaff.size)
        ? awayWindows(entries, stripStaff, nightStaff)
        : null,
    [entries, stripStaff, nightStaff],
  );
  const outsideWindows = useMemo(
    () => outsideEntries && awayWindows(outsideEntries, names, nightStaff),
    [outsideEntries, names, nightStaff],
  );
  const loadedWindows = inStrip ? stripWindows : outsideWindows;

  const first = Math.max(0, daysBetween(view.tilesStart, view.start));
  const last = first + view.weeks * 7;
  const days = useMemo(
    () =>
      strip.slice(first, last).map((day, i, shown): CalendarDay => {
        const plan = owners.get(day.date)?.id;
        const before = shown[i - 1];
        return {
          ...day,
          label: dayText(day.date),
          longLabel: longDay(day.date),
          className: [
            day.weekday === 0 || day.weekday === 6 ? "is-weekend" : "",
            i > 0 && i % 7 === 0 ? "is-week" : "",
            before && owners.get(before.date)?.id !== plan ? "is-cut" : "",
            day.date === today ? "is-today" : "",
          ]
            .filter(Boolean)
            .join(" "),
        };
      }),
    [strip, first, last, owners, today],
  );
  const bars = useMemo(
    () =>
      entries &&
      barsByPerson(
        entries,
        days.map((day) => day.date),
      ),
    [entries, days],
  );
  const stripPeople = useMemo(
    () => entries && peopleByDay(entries, stripDates, (id) => names.has(id)),
    [entries, stripDates, names],
  );
  const people = useMemo(
    () => stripPeople && stripPeople.slice(first, last),
    [stripPeople, first, last],
  );
  const night = useMemo(
    () =>
      stripWindows && nightHours && nightStaff.size > 0
        ? {
            total: nightStaff.size,
            away: nightStaffAway(
              stripWindows.night,
              days.map((day) => day.date),
              nightHours,
            ),
          }
        : null,
    [days, nightStaff, nightHours, stripWindows],
  );

  const weeksNotice = entries
    ? ""
    : saved.error
      ? "Time off for these dates couldn't be loaded."
      : "Loading time off…";
  useAnnouncement(weeksNotice);
  const tiles = useMemo(
    () =>
      Array.from(
        { length: Math.ceil(stripDates.length / 7) },
        (_, week): WeekTile => {
          const from = week * 7;
          const start = stripDates[from] ?? "";
          const end =
            stripDates[Math.min(from + 6, stripDates.length - 1)] ?? start;
          const title = dateSpanLabel(start, end);
          const { schedule } = home;
          const outside =
            schedule !== null &&
            (end < schedule.start_date || start > schedule.end_date);
          const own = stripPeople?.slice(from, from + 7);
          if (!own)
            return {
              key: start,
              title,
              sub: saved.error ? "Not loaded" : "Checking…",
              outside,
            };
          const away = new Set(own.flatMap((day) => [...day.off, ...day.away]))
            .size;
          const waiting = rows.filter(
            (row) =>
              row.status === "requested" && touches(row.entry, start, end),
          ).length;
          const awayText = away
            ? `${plural(away, "person", "people")} away`
            : "nobody away";
          const mark = (on: boolean, tick: WeekTick) => (on ? tick : "off");
          return {
            key: start,
            title,
            sub: waiting
              ? `${waiting} waiting`
              : away
                ? `${away} away`
                : "Nobody away",
            alert: waiting > 0,
            outside,
            label: `${title}: ${waiting ? `${waiting} waiting for an answer, ` : ""}${awayText}`,
            ticks: [
              own.map((day) =>
                mark(day.off.length + day.away.length > 0, "on"),
              ),
              own.map((day) => mark(day.asked.length > 0, "alert")),
            ],
          };
        },
      ),
    [stripDates, home, stripPeople, saved.error, rows],
  );

  const windows = around.currentData ? loadedWindows : null;
  const asked = useMemo(
    () => approvedWindows(unanswered, (id) => names.has(id)),
    [unanswered, names],
  );
  // A failed read counts as done: the sentence then says what is missing.
  const surroundings = useMemo<Surroundings | null>(
    () =>
      windows || around.error
        ? { windows, asked, names, nightStaff, nightHours, openShiftsOn }
        : null,
    [windows, asked, around.error, names, nightStaff, nightHours, openShiftsOn],
  );
  const effects = useMemo(() => {
    // Only the existing absences are shared by requests for the same night.
    const awayByNight = new Map<string, ReadonlySet<string>>();
    return new Map(
      rows.map((row) => {
        const { entry, status } = row;
        const check = checkFor(entry);
        if (status === "requested")
          return [
            entry.id,
            {
              text: surroundings
                ? requestEffect(
                    entry,
                    check,
                    surroundings,
                    datesByRequest.get(entry.id)!,
                    awayByNight,
                  )
                : "Checking the schedule…",
              href: null,
            },
          ];
        if (status === "denied") return [entry.id, { text: "", href: null }];
        if (!check || check === "skipped")
          return [entry.id, { text: "Checking the schedule…", href: null }];
        const { shifts } = check;
        return [
          entry.id,
          {
            text:
              shifts?.length === 0 ? "" : shiftsSentence(entry, shifts, true),
            href: firstShiftHref(shifts ?? []),
          },
        ];
      }),
    );
  }, [rows, checkFor, surroundings, datesByRequest]);
  const planHref = (row: RequestRow) => effects.get(row.entry.id)?.href ?? null;
  // Read actual intervals across every non-archived plan, including carry-in
  // from the previous night. Share the strip's shift reads per person.
  const candidates = useMemo(() => {
    const people = new Map<string, PtoEntry>();
    const requests: {
      entry: PtoEntry;
      len: number;
      coworkerOverlap: number;
    }[] = [];
    // Keep the per-person shift reads alive across entry refreshes.
    // Suggestions below still wait for fresh calendar and request data.
    if (!loadedWindows) return { people, requests };
    const absences = [loadedWindows.off, loadedWindows.away];
    for (const { entry, status } of rows) {
      if (status !== "requested") continue;
      const check = checkFor(entry);
      if (!check || check === "skipped" || !check.shifts) continue;
      // Avoid a shift read if no other start can fit in the remaining strip.
      const len = daysBetween(entry.start_date, entry.end_date) + 1;
      if (len < 1 || len > stripDates.length) continue;
      const needsTomorrow =
        (entry.end_time ?? "0000") <= (entry.start_time ?? "0000");
      const limit =
        stripDates.length - (needsTomorrow && lastDate === LAST_DAY ? 1 : 0);
      const latest = stripDates[limit - len];
      if (
        !latest ||
        latest < today ||
        (latest === entry.start_date &&
          (latest === firstDate || latest === today))
      )
        continue;
      const { away: coworkerOverlap } = absenceOverlap(entry, absences);
      if (!check.shifts.length && !coworkerOverlap) continue;
      people.set(entry.employee_id, entry);
      requests.push({ entry, len, coworkerOverlap });
    }
    return { people, requests };
  }, [rows, loadedWindows, checkFor, stripDates, firstDate, lastDate, today]);
  const impact = useStripShifts(
    candidates.people,
    firstDate,
    through,
    schedulesKnown ? schedules : null,
  );
  const shiftsInStrip = impact.currentData;
  const openWindows = useMemo(() => {
    const map = new Map<
      string,
      { start: string; end: string; label: string }
    >();
    if (
      !windows ||
      !stripWindows ||
      !shiftsInStrip ||
      !saved.currentData ||
      !requests.currentData
    )
      return map;
    // Include the morning after the last tile. A partial-day request can
    // extend into it, or start after a coworker's absence has already ended.
    const unavailable = [stripWindows.off, stripWindows.away];
    for (const { entry, len, coworkerOverlap } of candidates.requests) {
      const shifts = shiftsInStrip.get(entry.employee_id);
      if (!shifts) continue;
      const from = entry.start_time ?? "0000";
      const to = entry.end_time ?? "0000";
      const clock = (date: string, time: string) =>
        `${date}T${time.slice(0, 2)}:${time.slice(2)}:00`;
      // Count-only impact returns shifts in start order. A shift ending
      // exactly at the requested start leaves that interval free.
      let next = 0;
      const busyOnDate = stripDates.map((d) => {
        const start = clock(d, from);
        const last = to <= from ? moveDate(d, 1) : d;
        if (!last) return true;
        while (
          next < shifts.length &&
          shifts[next]!.actual_end_datetime <= start
        )
          next++;
        return (
          next < shifts.length &&
          shifts[next]!.actual_start_datetime < clock(last, to)
        );
      });
      let best: {
        start: string;
        end: string;
        dist: number;
        away: number;
      } | null = null;
      let lastBusy = -1;
      for (let i = 0; i < stripDates.length; i++) {
        if (busyOnDate[i]) lastBusy = i;
        const first = i + 1 - len;
        if (first <= lastBusy) continue;
        const start = stripDates[first]!;
        const end = stripDates[i]!;
        if (start === entry.start_date || start < today) continue;
        // Compare distinct coworkers across the entire proposed absence,
        // just as for the original request. Two days can affect different people.
        const proposed = { ...entry, start_date: start, end_date: end };
        const { own, away } = absenceOverlap(proposed, unavailable);
        if (own) continue;
        const dist = Math.abs(daysBetween(entry.start_date, start));
        if (
          !best ||
          away < best.away ||
          (away === best.away && dist < best.dist)
        ) {
          best = { start, end, dist, away };
        }
      }
      if (best && (best.away === 0 || best.away < coworkerOverlap)) {
        map.set(entry.id, {
          start: best.start,
          end: best.end,
          label: `${entryPeriod({ ...entry, start_date: best.start, end_date: best.end })} · ${best.away} away`,
        });
      }
    }
    return map;
  }, [
    candidates,
    windows,
    stripDates,
    stripWindows,
    shiftsInStrip,
    saved.currentData,
    requests.currentData,
    today,
  ]);
  /** Nothing to move, nobody off, and not at the same time as another one. */
  const clear = useMemo(() => {
    if (!windows || !requests.currentData) return [];
    const free = rows.filter((row) => {
      if (row.status !== "requested") return false;
      const check = checkFor(row.entry);
      return (
        check &&
        check !== "skipped" &&
        check.shifts?.length === 0 &&
        overlappingEntries(row.entry, windows.off, row.entry.id).next().done
      );
    });
    const conflicts = overlappingRequestIds(free.map((row) => row.entry));
    return free.filter((row) => !conflicts.has(row.entry.id));
  }, [rows, checkFor, windows, requests.currentData]);

  /* ---------- Showing a request in the calendar ---------- */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [jump, setJump] = useState<CalendarTarget | null>(null);
  const [reveal, setReveal] = useState<{
    entryId: string | null;
    employeeId: string;
  } | null>(null);
  const [followed, setFollowed] = useState<CalendarTarget | null>(null);
  if (
    link &&
    link !== followed &&
    (link.endDate || link.requestId || requests.data)
  ) {
    setFollowed(link);
    setJump(null);
    // A saved decision can leave the pending list. Never redirect a link
    // for that request to another one that starts on the same day.
    let entryId = link.requestId;
    if (entryId === null && link.endDate === null) {
      const own = rows.filter(
        (row) => row.entry.employee_id === link.employeeId,
      );
      const request =
        own.find((row) => row.entry.start_date === link.date) ??
        own.find((row) => touches(row.entry, link.date, link.date));
      entryId = request?.entry.id ?? null;
    }
    setSelectedId(entryId);
    setReveal({ entryId, employeeId: link.employeeId });
  }
  const revealed = useRef<typeof reveal>(null);
  const ready = entries !== null;
  useEffect(() => {
    if (!reveal || !ready || revealed.current === reveal) return;
    revealed.current = reveal;
    const find = (name: string, id: string) =>
      table.current?.querySelector<HTMLElement>(
        `[${name}="${CSS.escape(id)}"]`,
      );
    scrollIntoViewGently(
      (reveal.entryId && find("data-entry", reveal.entryId)) ||
        find("data-person", reveal.employeeId),
    );
  }, [reveal, ready]);
  useEffect(() => {
    if (highlightedId)
      scrollIntoViewGently(
        table.current?.querySelector<HTMLElement>(
          `[data-person="${CSS.escape(highlightedId)}"]`,
        ),
      );
  }, [highlightedId]);
  function show(row: RequestRow) {
    const { entry } = row;
    const firstDay = days[0]?.date ?? "";
    const inWeeks = touches(entry, firstDay, days.at(-1)?.date ?? "");
    // Other weeks or a search can hide a selected request. Then show it again.
    if (
      entry.id === selectedId &&
      inWeeks &&
      visible.some((e) => e.id === entry.employee_id)
    ) {
      setSelectedId(null);
      return;
    }
    onShow(entry.employee_id, inWeeks ? null : entry.start_date);
    setSelectedId(entry.id);
    setJump({
      employeeId: entry.employee_id,
      date:
        inWeeks && entry.start_date < firstDay ? firstDay : entry.start_date,
      requestId: entry.id,
      endDate: null,
    });
    setReveal({ entryId: entry.id, employeeId: entry.employee_id });
  }

  function showWindow(
    employeeId: string,
    date: string,
    requestId: string | null,
  ) {
    onShow(employeeId, date);
    setSelectedId(requestId);
    setReveal(null);
    setJump({
      employeeId,
      date,
      requestId,
      endDate: null,
      preview: requestId === null,
    });
    focusAfter(focusCalendarCell);
  }

  /* ---------- Answers ---------- */
  const [answered, setAnswered] = useState<readonly string[]>([]);
  const invalidateApprovalRef = useRef<() => void>(() => {});
  const reloadEntries = (kind?: "availability" | "pto") => {
    invalidateApprovalRef.current();
    if (kind !== "availability") requests.reload();
    saved.reload(kind);
    if (!inStrip) outside.reload(kind);
  };
  // Use the rows returned by this write, against the windows still open
  // when it completes. Incomplete reads and external changes still reload.
  const applyPto = useStableHandler((changes: readonly PtoEntry[]) => {
    requests.applyPto(changes);
    saved.applyPto(changes);
    outside.applyPto(changes);
  });
  function applyEntry(entry?: Entry) {
    if (entry && "status" in entry) applyPto([entry]);
    else reloadEntries("availability");
  }
  const inCard = (id: string, part: string) =>
    list.current?.querySelector<HTMLElement>(
      `[data-request="${CSS.escape(id)}"] ${part}`,
    );
  const schedulesVersion = useMemo(
    () => schedules.map((s) => `${s.id}:${s.revision}`).join(","),
    [schedules],
  );
  const canApproveCurrent =
    requests.currentData !== null && schedulesKnown && !requests.loading;
  const { key: place, search: address } = useLocation();

  function commitDecision(row: RequestRow, status: Answer) {
    decisions.change(row, status, (saved) => {
      clearQuickUndo(row.entry.id);
      setAnswered([row.entry.id]);
      applyPto(saved.map((item) => item.entry));
      // Approve and Deny make way for Undo.
      focusAfter(
        () => inCard(row.entry.id, "[data-undo]") ?? listTitle.current,
        true,
      );
    });
  }
  function undo(row: RequestRow) {
    decisions.change(row, "requested", (saved) => {
      setAnswered([]);
      applyPto(saved.map((item) => item.entry));
      focusAfter(
        () => inCard(row.entry.id, "[data-approve]") ?? listTitle.current,
        true,
      );
    });
  }
  function approveAll(targets: readonly RequestRow[]) {
    if (targets.length === 0) return;
    decisions.change(
      targets,
      "approved",
      (saved) => {
        if (
          quickUndo &&
          saved.some((row) => row.entry.id === quickUndo.entry.id)
        )
          clearQuickUndo(quickUndo.entry.id);
        setAnswered(saved.map((row) => row.entry.id));
        applyPto(saved.map((row) => row.entry));
        // The button goes away as soon as fewer than two are left.
        focusAfter(() => listTitle.current, true);
      },
      () => reloadEntries("pto"),
    );
  }
  const justAnswered = rows.filter(
    (row) => row.status !== "requested" && answered.includes(row.entry.id),
  );
  const single = justAnswered.length === 1 ? justAnswered[0] : undefined;
  function closeAnswer(byHand: boolean) {
    setAnswered([]);
    if (byHand) focusAfter(() => listTitle.current, true);
  }

  /* ---------- Quick-save and request window moves ---------- */
  const [quickUndo, setQuickUndo] = useState<
    | { kind: "created"; entry: Entry; label: string; employeeName: string }
    | {
        kind: "moved";
        entry: PtoEntry;
        prevStart: string;
        prevEnd: string;
        employeeName: string;
      }
    | null
  >(null);

  function clearQuickUndo(id: string) {
    setQuickUndo((last) => (last?.entry.id === id ? null : last));
  }

  // Refreshing the dates removes Move here. The name stays on the card.
  function focusRequest(id: string, options?: FocusOptions) {
    focusAfter(() => {
      const name = inCard(id, "button[aria-pressed]");
      (name ?? listTitle.current)?.focus(options);
      return null;
    }, true);
  }

  function calendarCell() {
    return table.current?.querySelector<HTMLElement>("tbody [tabindex='0']");
  }

  function focusCalendarCell() {
    const cell = calendarCell();
    (cell ?? listTitle.current)?.focus({ preventScroll: true });
    cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return null;
  }

  function closeQuick(byHand: boolean) {
    setQuickUndo(null);
    if (!byHand || !quickUndo) return;
    if (quickUndo.kind === "moved") focusRequest(quickUndo.entry.id);
    else
      focusAfter(
        () =>
          calendarCell() ??
          table.current?.querySelector<HTMLInputElement>(
            'input[type="search"]',
          ),
        true,
      );
  }

  const staleBulkTitleId = useId();
  const [pendingBulk, setPendingBulk] = useState<{
    readonly items: readonly {
      readonly id: string;
      readonly revision: number;
      readonly employeeName: string;
      readonly period: string;
    }[];
    readonly checkSignature: string;
  } | null>(null);
  const bulkCheckSignature = useMemo(() => {
    const offSig = (windows?.off ?? [])
      .map((item) => `${item.entry.id}:${item.entry.revision}`)
      .sort()
      .join(",");
    return `${schedulesVersion}|${offSig}`;
  }, [schedulesVersion, windows?.off]);
  // If eligible clear requests drop below 2 while the modal is open, clear
  // consent permanently so a later count of 2 never resurrects a stale dialog.
  if (pendingBulk !== null && clear.length < 2) setPendingBulk(null);
  const bulkMatches =
    pendingBulk !== null &&
    canApproveCurrent &&
    clear.length > 1 &&
    pendingBulk.checkSignature === bulkCheckSignature &&
    clear.length === pendingBulk.items.length &&
    pendingBulk.items.every(
      (item, index) =>
        clear[index]?.entry.id === item.id &&
        clear[index]?.entry.revision === item.revision,
    );
  function closeBulkApproval() {
    setPendingBulk(null);
    focusAfter(() => listTitle.current, true);
  }
  const [railPref, setRailPref] = useState<boolean | null>(null);
  const [hadRequests, setHadRequests] = useState(false);
  const [checkingQuick, setCheckingQuick] = useState(false);
  const quickCheckRef = useRef(false);
  if (rows.length > 0 && !hadRequests) setHadRequests(true);

  async function quickSaveEntry(
    kind: EntryKind,
    employeeId: string,
    from: string,
    to: string,
  ) {
    if (quickCheckRef.current) return;
    const empName =
      staff.find((e) => e.id === employeeId)?.display_name ?? "Employee";
    const payload = draftOf(kind, employeeId, from, to);
    const blocksShifts =
      ("status" in payload && payload.status === "approved") ||
      ("entry_type" in payload &&
        (payload.entry_type === "unavailable" ||
          payload.entry_type === "hard_block"));
    if (blocksShifts) {
      quickCheckRef.current = true;
      setCheckingQuick(true);
      try {
        const hits = await affectedShifts(payload);
        const ownPtoConflict =
          "status" in payload &&
          windows !== null &&
          approvalOverlap(payload, windows.off).own;
        if (hits.length > 0 || ownPtoConflict) {
          open(null, payload);
          return;
        }
      } catch {
        open(null, payload);
        return;
      } finally {
        quickCheckRef.current = false;
        setCheckingQuick(false);
      }
    }
    void editor.run(() => saveEntry(null, payload), {
      success: null,
      onSuccess: (created) => {
        setAnswered([]);
        setQuickUndo({
          kind: "created",
          entry: created,
          label: kind.label,
          employeeName: empName,
        });
        applyEntry(created);
      },
    });
  }

  function moveRequestWindow(row: RequestRow, start: string, end: string) {
    const prevStart = row.entry.start_date;
    const prevEnd = row.entry.end_date;
    const moved = { ...row.entry, start_date: start, end_date: end };
    const acceptClearMove = beginMoveCheck(moved);
    void editor.run(
      async () => {
        const { shifts, own } = await requestConflicts(moved);
        if (own || shifts.length) {
          impact.invalidate();
          if (own) reloadEntries();
          throw new Error(
            own
              ? ownTimeOffConflict
              : "The schedule changed. Choose another time off window.",
          );
        }
        return updatePto(row.entry, {
          ...entryData(moved),
          status: moved.status,
        });
      },
      {
        success: null,
        onSuccess: (updated) => {
          decisions.forget(updated.id);
          setAnswered([]);
          setQuickUndo({
            kind: "moved",
            entry: updated,
            prevStart,
            prevEnd,
            employeeName: row.employeeName,
          });
          showWindow(updated.employee_id, updated.start_date, updated.id);
          acceptClearMove(updated);
          applyEntry(updated);
        },
        // A conflict refresh can also remove the suggestion. Keep the error in view.
        onFailure: () => focusRequest(row.entry.id, { preventScroll: true }),
      },
    );
  }

  async function undoQuickAction() {
    if (!quickUndo || busy) return;
    const target = quickUndo.entry;
    const result = await editor.run<Entry>(
      () =>
        quickUndo.kind === "created"
          ? archiveEntry(target)
          : updatePto(quickUndo.entry, {
              ...entryData(quickUndo.entry),
              status: quickUndo.entry.status,
              start_date: quickUndo.prevStart,
              end_date: quickUndo.prevEnd,
            }),
      {
        success: null,
        onSuccess: (saved) => {
          if ("status" in target) decisions.forget(target.id);
          closeQuick(true);
          applyEntry(saved);
        },
      },
    );
    if (result?.status === "stale_revision") closeQuick(true);
  }

  /* ---------- Adding and editing ---------- */
  const editor = useEntryEditor((entry) => {
    // Saving, archiving or reloading supersedes the previous Undo revision.
    if (entry) {
      clearQuickUndo(entry.id);
      if ("status" in entry) decisions.forget(entry.id);
    }
    // Saving a recurring set of availability entries returns no single row.
    applyEntry(entry);
  });
  const { draft, open } = editor;
  const openEntryForReview = useStableHandler((entry: Entry) => {
    // Opens the editor after a failed approval lookup once checking clears;
    // still guard against unrelated writes.
    if (decisions.busy || editor.busy || checkingQuick) return;
    onClearPrefill();
    rememberOrigin();
    open(entry, entryData(entry));
  });
  const approvalGuard = usePtoApprovalGuard<RequestRow>({
    canApprove: canApproveCurrent,
    busy: decisions.busy || editor.busy || checkingQuick,
    deps: [
      requests.currentData,
      saved.currentData,
      outside.currentData,
      loadedShifts.currentData,
      schedulesVersion,
      schedulesKnown,
      staff,
      address,
      place,
    ],
    isCurrentEntry: (entry) =>
      requests.currentData?.some(
        (item) =>
          item.id === entry.id &&
          item.revision === entry.revision &&
          item.status === "requested",
      ) ?? false,
    onApproved: (row) => commitDecision(row, "approved"),
    onLookupFailed: (row) => openEntryForReview(row.entry),
  });
  invalidateApprovalRef.current = approvalGuard.invalidate;
  function decide(row: RequestRow, status: Answer) {
    if (status === "denied") {
      commitDecision(row, "denied");
      return;
    }
    approvalGuard.approve(row);
  }
  const busy =
    decisions.busy || editor.busy || checkingQuick || approvalGuard.checking;
  function openBulkApproval() {
    if (!canApproveCurrent || busy || clear.length < 2) return;
    setPendingBulk({
      items: clear.map((row) => ({
        id: row.entry.id,
        revision: row.entry.revision,
        employeeName: row.employeeName,
        period: entryPeriod(row.entry),
      })),
      checkSignature: bulkCheckSignature,
    });
  }
  const headerBusy = busy || approvalGuard.hasWarning;
  useEffect(() => {
    onBusyChange?.(headerBusy);
  }, [headerBusy, onBusyChange]);
  useEffect(
    () => () => {
      onBusyChange?.(false);
    },
    [onBusyChange],
  );
  const [chooser, setChooser] = useState<{
    employeeId: string;
    from: string;
    to: string;
    at: { x: number; y: number };
    /** A shortcut or link can leave for another page or address. */
    place: string;
  } | null>(null);
  if (chooser && chooser.place !== place) setChooser(null);
  const adding = useMemo(
    () =>
      chooser && {
        employeeId: chooser.employeeId,
        anchorDate: chooser.from,
        hoverDate: chooser.to,
      },
    [chooser],
  );
  // A link to this page can replace the view under an open editor.
  // The page guard handles unsaved edits before the address changes.
  const [lastAddress, setLastAddress] = useState(address);
  if (address !== lastAddress) {
    setLastAddress(address);
    if (!editor.busy) {
      if (draft) editor.close();
      editor.setConfirmation(null);
    }
  }
  /** The cell, bar or button to return to. */
  const origin = useRef<HTMLElement | null>(null);
  function rememberOrigin() {
    origin.current =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null;
  }
  const seenLink = useRef<CalendarTarget | null>(null);
  const linkedToDay = useRef(false);
  useEffect(() => {
    if (link !== seenLink.current) {
      seenLink.current = link;
      linkedToDay.current = link !== null;
    }
    if (draft || chooser || editor.busy || saved.loading) return;
    const from = origin.current;
    const linked = linkedToDay.current;
    origin.current = null;
    linkedToDay.current = false;
    if (!from && !linked) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== from) return;
    if (from?.isConnected) {
      from.focus();
      return;
    }
    // A saved entry can move to another cell or leave the page, and a link can
    // replace the focused cell or the list. The grid's tab stop is then the
    // same day, or the linked one.
    focusCalendarCell();
  });
  const add = useStableHandler(
    (
      employeeId: string,
      from: string,
      to: string,
      at: { x: number; y: number },
    ) => {
      if (busy) return;
      onClearPrefill();
      rememberOrigin();
      // Quick saves always create active entries. For an inactive employee
      // let the manager choose the status in the full editor.
      if (!names.has(employeeId)) {
        open(null, draftOf(entryKinds[0]!, employeeId, from, to));
        return;
      }
      setChooser({ employeeId, from, to, at, place });
    },
  );
  const openEntry = useStableHandler((entry: Entry) => {
    // An answer that is being saved changes the entry's revision.
    if (busy) return;
    onClearPrefill();
    rememberOrigin();
    open(entry, entryData(entry));
  });
  function openNew(
    kind: EntryKind,
    employeeId: string,
    from: string,
    to: string,
    lockKind = false,
  ) {
    onClearPrefill();
    open(null, draftOf(kind, employeeId, from, to), lockKind);
  }
  const prefill =
    link?.endDate && link.employeeId === highlightedId ? link : null;
  const newDate =
    prefill?.date ??
    days.find((day) => day.date === today)?.date ??
    days[0]?.date ??
    today;
  const onlyPerson = visible.length === 1 ? (visible[0]?.id ?? "") : "";
  const handledAddId = useRef<number | null>(null);
  useEffect(() => {
    if (!addRequest || handledAddId.current === addRequest.id) return;
    if (busy) return;
    handledAddId.current = addRequest.id;
    if (!draft && !approvalGuard.hasWarning) {
      openNew(
        addRequest.kind,
        highlightedId ?? onlyPerson,
        newDate,
        prefill?.endDate ?? newDate,
        true,
      );
    }
    onAddHandled?.();
  });

  const waiting = rows.filter((row) => row.status === "requested").length;
  // Keep rail closed during initial load so empty state never snaps 316px wide.
  const showRail =
    railPref !== null
      ? railPref
      : rows.length > 0 ||
        hadRequests ||
        Boolean(requests.error) ||
        Boolean(decisions.feedback);
  const collapseRail = !showRail;
  return (
    <>
      <div className="week-bar off-weeks">
        <button
          type="button"
          className="btn off-turn"
          aria-label="Earlier weeks"
          title="Earlier weeks"
          disabled={view.tilesStart === "0001-01-01"}
          onClick={() => onPage(-1)}
        >
          ‹
        </button>
        <WeekTiles
          tiles={tiles}
          shown={(key) => key >= view.start && key <= (days.at(-1)?.date ?? "")}
          onSelect={onWeek}
        />
        <button
          type="button"
          className="btn off-turn"
          aria-label="Later weeks"
          title="Later weeks"
          disabled={lastDate === LAST_DAY}
          onClick={() => onPage(1)}
        >
          ›
        </button>
        <PeriodSwitch value={view.weeks} onChange={onWeeks} />
        <button
          type="button"
          className={`btn btn-sm${showRail ? " is-on" : ""}`}
          aria-pressed={showRail}
          onClick={() => setRailPref(!showRail)}
        >
          Requests{waiting > 0 ? ` (${waiting})` : ""}
        </button>
        {waiting > 0 && showRail && (
          <button
            type="button"
            className="btn off-jump"
            onClick={() => {
              listTitle.current?.focus({ preventScroll: true });
              listTitle.current?.scrollIntoView({ block: "start" });
            }}
          >
            {waiting} waiting for an answer ↓
          </button>
        )}
      </div>
      {!draft && (
        <RecordFeedback
          feedback={editor.feedback}
          busy={editor.busy}
          onReload={() => {
            editor.setFeedback(null);
            reloadEntries();
          }}
          reloadLabel="Reload"
        />
      )}
      {saved.error && (
        <LoadError message={saved.error} onRetry={saved.reload} />
      )}
      {outside.error && (
        <LoadError message={outside.error} onRetry={outside.reload} />
      )}
      {failed && (
        <LoadError
          message="Couldn’t check the shifts affected by some time off requests."
          onRetry={retryFailed}
        />
      )}
      {impact.error && (
        <LoadError
          message="Couldn’t check alternative dates for time off."
          onRetry={impact.reload}
        />
      )}
      {schedulesKnown && loadedShifts.error && (
        <LoadError
          message="The shifts behind the calendar couldn't be loaded. Time off is still shown."
          onRetry={retryShifts}
        />
      )}
      <div className={`off-columns${collapseRail ? " is-rail-collapsed" : ""}`}>
        <TimeOffCalendar
          tableRef={table}
          staff={visible}
          names={names}
          days={days}
          bars={bars}
          people={people}
          activeStaffCount={names.size}
          night={night}
          shifts={byPerson}
          selectedId={selectedId}
          highlightedId={highlightedId}
          target={jump ?? link}
          onClearPrefill={onClearPrefill}
          adding={adding}
          search={search}
          onSearch={onSearch}
          notice={weeksNotice}
          onAdd={add}
          onOpen={openEntry}
          onShowAll={onShowAll}
        />
        {!collapseRail && (
          <RequestList
            listRef={list}
            titleRef={listTitle}
            rows={rows}
            loaded={requests.data !== null}
            error={requests.error}
            onRetry={requests.reload}
            busy={busy}
            canApprove={canApproveCurrent}
            approveDisabledTitle={
              !schedulesKnown
                ? "Load schedules before approving requests"
                : "Waiting for requests to finish loading"
            }
            checkingApproveId={approvalGuard.checkingId}
            feedback={decisions.feedback}
            onReload={() => {
              decisions.forget();
              recheck();
              reloadEntries();
              listTitle.current?.focus();
            }}
            effectOf={(row) => effects.get(row.entry.id)?.text ?? ""}
            statusTagOf={(row) => {
              const check = checkFor(row.entry);
              if (!check || check === "skipped") return null;
              if (check.shifts === null)
                return {
                  label: "Check failed",
                  tone: "tag-danger",
                  primary: false,
                };
              const shiftCount = check.shifts.length;
              if (shiftCount > 0)
                return {
                  label: `${shiftCount} ${shiftCount === 1 ? "shift" : "shifts"} to move`,
                  tone: "tag-warn",
                  primary: false,
                };
              if (windows === null) {
                if (around.error)
                  return {
                    label: "Check failed",
                    tone: "tag-danger",
                    primary: false,
                  };
                return null;
              }
              const { own: hasOwnOverlap } = approvalOverlap(
                row.entry,
                windows.off,
                row.entry.id,
              );
              if (hasOwnOverlap)
                return {
                  label: "Overlapping time off",
                  tone: "tag-warn",
                  primary: false,
                };
              return { label: "0 shifts", tone: "tag-ok", primary: true };
            }}
            suggestionOf={(row) => openWindows.get(row.entry.id) ?? null}
            onDoneTriaging={() => setRailPref(false)}
            onJumpWindow={(row, start) =>
              showWindow(row.entry.employee_id, start, null)
            }
            onMoveWindow={moveRequestWindow}
            scheduleHrefOf={planHref}
            selectedId={selectedId}
            hideUndoForId={null}
            onSelect={show}
            onDecide={decide}
            onUndo={undo}
            onOpen={(row) => openEntry(row.entry)}
            clear={clear.length}
            onApproveClear={openBulkApproval}
          />
        )}
      </div>
      {approvalGuard.warningDialog}
      {pendingBulk &&
        (bulkMatches ? (
          <Confirmation
            title={`Approve ${pendingBulk.items.length} time off requests?`}
            confirmLabel={`Approve ${pendingBulk.items.length} requests`}
            busyLabel="Approving…"
            busy={busy}
            onCancel={closeBulkApproval}
            onConfirm={() => {
              if (!bulkMatches || busy || !canApproveCurrent) return;
              const targetById = new Map(
                clear.map((row) => [row.entry.id, row]),
              );
              const targets = pendingBulk.items.flatMap((item) => {
                const match = targetById.get(item.id);
                return match && match.entry.revision === item.revision
                  ? [match]
                  : [];
              });
              if (targets.length !== pendingBulk.items.length) return;
              setPendingBulk(null);
              approveAll(targets);
            }}
          >
            <p>
              None of these requests overlap a scheduled shift or approved time
              off:
            </p>
            <ul className="bullets">
              {pendingBulk.items.map((item) => (
                <li key={item.id}>
                  <strong>{item.employeeName}</strong> — {item.period}
                </li>
              ))}
            </ul>
          </Confirmation>
        ) : (
          <ModalDialog
            aria-labelledby={staleBulkTitleId}
            busy={busy}
            onClose={closeBulkApproval}
          >
            <div className="dialog-head">
              <span className="dialog-tone-icon is-warning" aria-hidden="true">
                <AlertTriangleIcon />
              </span>
              <h2 id={staleBulkTitleId}>Requests changed before approval</h2>
            </div>
            <p className="notice notice-warn">
              Eligible requests or schedule checks changed while this
              confirmation was open. Review the updated request list before
              approving.
            </p>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={closeBulkApproval}
              >
                Review updated list
              </button>
            </div>
          </ModalDialog>
        ))}
      {justAnswered.length > 0 && (
        <AnswerBar
          key={answered.join()}
          busy={busy}
          onUndo={single ? () => undo(single) : null}
          onClose={closeAnswer}
        >
          {single ? (
            <>
              {single.status === "approved" ? "Approved" : "Denied"}{" "}
              {single.employeeName}, {entryPeriod(single.entry)}.{" "}
              {effects.get(single.entry.id)?.text}{" "}
              {planHref(single) && (
                <Link to={planHref(single)!}>Open the schedule</Link>
              )}
            </>
          ) : (
            `Approved ${justAnswered.length} requests. Each card has its own Undo.`
          )}
        </AnswerBar>
      )}
      {quickUndo && justAnswered.length === 0 && (
        <AnswerBar
          key={quickUndo.entry.id + quickUndo.entry.revision}
          busy={busy}
          onUndo={() => void undoQuickAction()}
          onClose={closeQuick}
        >
          {quickUndo.kind === "created" ? (
            <>
              Added {quickUndo.label.toLowerCase()} for {quickUndo.employeeName}
              , {entryPeriod(quickUndo.entry)}.{" "}
              <button
                type="button"
                className="btn-link"
                disabled={busy}
                style={{ color: "inherit" }}
                onClick={() => {
                  const e = quickUndo.entry;
                  setQuickUndo(null);
                  openEntry(e);
                }}
              >
                Edit hours or notes
              </button>
            </>
          ) : (
            <>
              Moved {quickUndo.employeeName}&rsquo;s request to{" "}
              {entryPeriod(quickUndo.entry)}.
            </>
          )}
        </AnswerBar>
      )}
      {chooser && (
        <AddChooser
          name={
            staff.find((e) => e.id === chooser.employeeId)?.display_name ??
            "Employee"
          }
          from={chooser.from}
          to={chooser.to}
          at={chooser.at}
          busy={busy}
          onClose={() => setChooser(null)}
          onQuickSave={(kind) => {
            const target = chooser;
            setChooser(null);
            void quickSaveEntry(
              kind,
              target.employeeId,
              target.from,
              target.to,
            );
          }}
          onChooseDetails={(kind) => {
            const target = chooser;
            setChooser(null);
            openNew(kind, target.employeeId, target.from, target.to, false);
          }}
        />
      )}
      <EntryEditor
        editor={editor}
        employees={staff}
        overlap={
          !windows || !draft?.row || !("status" in draft.row)
            ? undefined
            : unanswered.includes(draft.row)
              ? approvalOverlap(draft.row, windows.off, draft.row.id)
              : undefined
        }
      />
    </>
  );
}
