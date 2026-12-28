import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type Ref,
  type SetStateAction,
} from "react";
import { Link } from "react-router";
import { CloseIcon } from "../components/icons";
import { useRovingButtons } from "../hooks/useRovingButtons";
import { daysBetween, rangeText } from "../inbox/words";
import { useAnnouncement } from "../lib/announce";
import type { Entry } from "../lib/availabilityPto";
import { positionDescriptionWithSlot } from "../lib/board";
import { shortMonths, shortWeekdays } from "../lib/calendar";
import { firstEscape } from "../lib/dialogFocus";
import type { Employee } from "../lib/employees";
import { scheduleClock } from "../lib/handoffWeeks";
import type { Assignment } from "../lib/schedules";
import { shiftShare } from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import { timeOfDayClass, timeOfDayOf, TIMES_OF_DAY } from "../lib/timeOfDay";
import { Popover } from "../Popover";
import { useStableHandler } from "../schedule/useStableHandler";
import { entryHours, entryHoursOnDate } from "./intervalPreview";
import {
  barWord,
  entryText,
  type Bar,
  type DayPeople,
  type PersonBars,
} from "./timeOffBars";
import type { Day } from "./timeOffWeeks";
import { useTimelineKeys } from "./useTimelineKeys";

export interface CalendarDay extends Day {
  readonly label: string;
  readonly longLabel: string;
  /** Weekend, first day of a week or schedule, today. */
  readonly className: string;
}

/** The days being chosen by dragging or with Shift and the arrow keys. */
export interface Selection {
  readonly employeeId: string;
  readonly anchorDate: string;
  readonly hoverDate: string;
}

/** A day to put the grid's cursor on, such as the one a link points at. */
export interface CalendarTarget {
  readonly employeeId: string;
  readonly date: string;
  readonly requestId: string | null;
  /** Inclusive end for Add time off. Links to existing entries omit it. */
  readonly endDate: string | null;
  /** Highlight the suggested start without selecting a range for Enter. */
  readonly preview?: boolean;
}

type ShiftsByDate = ReadonlyMap<string, readonly Assignment[]>;

export interface NightStaff {
  readonly total: number;
  /** Who is away, for each day on screen. */
  readonly away: readonly ReadonlySet<string>[];
}

const NO_BARS: PersonBars = { lanes: 1, bars: [] };
/** More shifts than this on one day don't fit in a cell. */
const SHIFT_MARKS = 3;

const shiftText = (shift: Assignment) =>
  `${positionDescriptionWithSlot(shift)} ${scheduleClock(shift.schedule_date, shift.actual_start_datetime, shift.actual_end_datetime)}`;

function selectedDates({ anchorDate, hoverDate }: Selection): [string, string] {
  return anchorDate < hoverDate
    ? [anchorDate, hoverDate]
    : [hoverDate, anchorDate];
}

/** Only the pill moves between day changes. */
function DragPill({ range }: { range: Selection }) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const move = (e: MouseEvent) => setPoint({ x: e.clientX, y: e.clientY });
    window.addEventListener("mousemove", move);
    return () => window.removeEventListener("mousemove", move);
  }, []);
  const summary = useMemo(() => {
    const [first, last] = selectedDates(range);
    const span = daysBetween(first, last) + 1;
    return `${rangeText(first, last)} · ${plural(span, "day")}`;
  }, [range]);
  if (!point) return null;
  return (
    <div
      className="off-drag-pill"
      style={{
        left: Math.min(window.innerWidth - 190, Math.max(12, point.x + 12)),
        top: Math.max(12, point.y - 34),
      }}
      aria-hidden="true"
    >
      {summary}
    </div>
  );
}

export function TimeOffCalendar({
  tableRef,
  staff,
  names,
  days,
  bars,
  people,
  activeStaffCount,
  night,
  shifts,
  selectedId,
  highlightedId,
  target,
  onClearPrefill,
  adding,
  search,
  onSearch,
  notice,
  onAdd,
  onOpen,
  onShowAll,
}: {
  tableRef: Ref<HTMLDivElement>;
  /** The rows. The totals below them always count everyone. */
  staff: readonly Employee[];
  names: ReadonlyMap<string, string>;
  days: readonly CalendarDay[];
  /** Null until the entries for these days are read. */
  bars: ReadonlyMap<string, PersonBars> | null;
  people: readonly DayPeople[] | null;
  activeStaffCount: number;
  /** Null without the entries, or when nobody works nights. */
  night: NightStaff | null;
  shifts: ReadonlyMap<string, ShiftsByDate>;
  selectedId: string | null;
  highlightedId: string | null;
  target: CalendarTarget | null;
  onClearPrefill: () => void;
  /** The days whose kind of entry is being asked for. */
  adding: Selection | null;
  search: string;
  onSearch: (value: string) => void;
  /** Said below the table in place of the hint, as while loading. */
  notice: string;
  onAdd: (
    employeeId: string,
    from: string,
    to: string,
    at: { x: number; y: number },
  ) => void;
  onOpen: (entry: Entry) => void;
  /** Clears the search and filter that leave no rows. */
  onShowAll: () => void;
}) {
  const searchInput = useRef<HTMLInputElement>(null);
  const [dragRange, setDragRange] = useState<Selection | null>(null);
  // Releasing outside the table must not leave the next click armed.
  useEffect(() => {
    const cancel = () => setDragRange(null);
    window.addEventListener("mouseup", cancel);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("mouseup", cancel);
      window.removeEventListener("blur", cancel);
    };
  }, []);

  const add = useCallback(
    (
      employeeId: string,
      a: string,
      b: string,
      point?: { x: number; y: number },
    ) => {
      const cell = document.activeElement?.getBoundingClientRect();
      onAdd(
        employeeId,
        a < b ? a : b,
        a < b ? b : a,
        point ?? {
          x: cell?.left ?? window.innerWidth / 2,
          y: cell ? cell.bottom + 6 : window.innerHeight / 2,
        },
      );
    },
    [onAdd],
  );
  const keys = useTimelineKeys(staff, days, add);
  const { select } = keys;
  const { employee: activeEmployee, date: activeDate } = keys.active;
  const [reached, setReached] = useState<CalendarTarget | null>(null);
  if (target !== reached) {
    setReached(target);
    if (target) select(target.employeeId, target.date);
  }
  // Moving the cursor to a different day or row dismisses a linked range.
  const selectCell = useStableHandler(
    (employee: string, date: string | null) => {
      if (
        target?.endDate &&
        (employee !== target.employeeId || date !== target.date)
      )
        onClearPrefill();
      select(employee, date);
    },
  );
  const preview =
    target?.preview &&
    activeEmployee === target.employeeId &&
    activeDate === target.date
      ? {
          employeeId: activeEmployee,
          anchorDate: activeDate,
          hoverDate: activeDate,
        }
      : null;
  const selection = dragRange ?? adding ?? keys.range ?? preview;
  // An entry has one bar, even when it spans several days. Only its row
  // needs the selected ID.
  const selectedEmployeeId = useMemo(() => {
    if (selectedId === null || !bars) return null;
    for (const [employeeId, person] of bars)
      if (person.bars.some((bar) => bar.entry.id === selectedId))
        return employeeId;
    return null;
  }, [bars, selectedId]);
  // Stable, because it reads the cursor and every row gets it.
  const open = useStableHandler((bar: Bar) => {
    const column = days.findIndex((day) => day.date === activeDate);
    // Reached from one of its days with the keyboard: stay on that day.
    if (
      activeEmployee !== bar.entry.employee_id ||
      column < bar.from ||
      column > bar.to
    )
      select(bar.entry.employee_id, days[bar.from]?.date ?? null);
    onOpen(bar.entry);
  });

  const [summary, setSummary] = useState<{ date: string } | null>(null);
  const summaryCard = useRef<HTMLDivElement>(null);
  const awayFootRef = useRef<HTMLTableSectionElement>(null);
  const [summaryPos, setSummaryPos] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const chosenDate = summary?.date;
  const chosen = days.findIndex((day) => day.date === chosenDate);
  const hasSummaryTarget = chosen >= 0 && Boolean(people?.[chosen]);
  // Retire a day summary if its date leaves the visible calendar or its
  // trigger data goes away, without moving focus off period navigation.
  if (summary !== null && !hasSummaryTarget) setSummary(null);
  const away = useRovingButtons<HTMLTableRowElement>("horizontal");
  function toggleSummary(date: string) {
    setSummary(chosenDate === date ? null : { date });
  }
  const closeSummary = useCallback(() => {
    awayFootRef.current
      ?.querySelector<HTMLButtonElement>(
        '.off-away-row button[aria-pressed="true"]',
      )
      ?.focus({ preventScroll: true });
    setSummary(null);
  }, []);

  useLayoutEffect(() => {
    if (!hasSummaryTarget) return;
    const placeCard = () => {
      const trigger = awayFootRef.current?.querySelector<HTMLButtonElement>(
        '.off-away-row button[aria-pressed="true"]',
      );
      if (!trigger || !trigger.isConnected) {
        setSummary(null);
        return;
      }
      const card = summaryCard.current;
      if (!card) return;
      const anchor = trigger.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      const pad = 12;
      const left = Math.round(
        Math.max(
          pad,
          Math.min(
            anchor.left + anchor.width / 2 - box.width / 2,
            window.innerWidth - box.width - pad,
          ),
        ),
      );
      const above = anchor.top - box.height - 8;
      const top = Math.round(
        Math.max(
          pad,
          above >= pad
            ? above
            : Math.min(
                anchor.bottom + 8,
                window.innerHeight - box.height - pad,
              ),
        ),
      );
      setSummaryPos((cur) =>
        cur && cur.left === left && cur.top === top ? cur : { left, top },
      );
    };
    placeCard();
    const footEl = awayFootRef.current;
    const scrollEl = footEl?.closest<HTMLElement>(".off-scroll") ?? null;
    const mainEl =
      footEl?.closest<HTMLElement>(".main-content") ??
      document.querySelector<HTMLElement>(".main-content");
    const scrollers = [scrollEl, mainEl].filter(
      (el, i, arr): el is HTMLElement => el !== null && arr.indexOf(el) === i,
    );
    window.addEventListener("resize", placeCard);
    for (const el of scrollers) {
      el.addEventListener("scroll", placeCard, { passive: true });
    }
    const ro = new ResizeObserver(placeCard);
    if (scrollEl) ro.observe(scrollEl);
    if (footEl) ro.observe(footEl);
    if (summaryCard.current) ro.observe(summaryCard.current);
    return () => {
      window.removeEventListener("resize", placeCard);
      for (const el of scrollers) {
        el.removeEventListener("scroll", placeCard);
      }
      ro.disconnect();
    };
  }, [hasSummaryTarget, chosen, days.length]);

  useEffect(() => {
    if (!hasSummaryTarget) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!firstEscape(event)) return;
      if (document.querySelector("dialog[open], :popover-open")) return;
      event.preventDefault();
      closeSummary();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (document.querySelector("dialog[open]")) return;
      const targetEl = event.target;
      if (!(targetEl instanceof Node)) return;
      if (
        summaryCard.current?.contains(targetEl) ||
        awayFootRef.current?.contains(targetEl)
      )
        return;
      setSummary(null);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [hasSummaryTarget, closeSummary]);
  const list = useCallback(
    (ids: readonly string[]) =>
      ids.map((id) => names.get(id) ?? "Employee").join(", "),
    [names],
  );
  const renderPeopleLinks = (ids: readonly string[]) => (
    <span className="off-day-links">
      {ids.map((id, i) => (
        <span key={id}>
          {i > 0 && ", "}
          <Link to={`/employees?employee=${encodeURIComponent(id)}`}>
            {names.get(id) ?? "Employee"}
          </Link>
        </span>
      ))}
    </span>
  );
  const monthSpans = useMemo(() => {
    const spansYears =
      days.length > 0 &&
      days[0]!.date.slice(0, 4) !== days.at(-1)!.date.slice(0, 4);
    const groups: { key: string; label: string; span: number }[] = [];
    for (const day of days) {
      const ym = day.date.slice(0, 7);
      const last = groups.at(-1);
      if (last && last.key === ym) {
        last.span++;
      } else {
        const m = Number(day.date.slice(5, 7)) - 1;
        const yr = day.date.slice(2, 4);
        const showYr = spansYears || m === 0 || groups.length === 0;
        groups.push({
          key: ym,
          label: `${shortMonths[m] ?? ""}${showYr ? ` '${yr}` : ""}`,
          span: 1,
        });
      }
    }
    return groups;
  }, [days]);
  const dayDetails = useMemo(
    () =>
      people?.map((day, index) => {
        const nights = night?.away[index];
        return [
          day.off.length ? `Off: ${list(day.off)}.` : "",
          day.away.length ? `Cannot work: ${list(day.away)}.` : "",
          day.asked.length ? `Asked: ${list(day.asked)}.` : "",
          day.off.length + day.away.length + day.asked.length
            ? ""
            : "Nobody is away.",
          night && nights
            ? `Night staff here: ${night.total - nights.size} of ${night.total}${nights.size ? ` (not ${list([...nights])})` : ""}.`
            : "",
        ]
          .filter(Boolean)
          .join(" ");
      }),
    [people, night, list],
  );
  const detail =
    chosen < 0 ? "" : `${days[chosen]!.label}. ${dayDetails?.[chosen] ?? ""}`;
  useAnnouncement(detail);
  const range = keys.range;
  const tight = days.length > 14;
  const most = Math.max(
    1,
    ...(people ?? []).map((p) => p.off.length + p.away.length + p.asked.length),
  );
  const partial = useMemo(() => {
    if (!bars) return false;
    for (const person of bars.values())
      if (person.bars.some((bar) => !bar.entry.is_full_day)) return true;
    return false;
  }, [bars]);
  const floorStats = useMemo(() => {
    if (!people || !activeStaffCount) return null;
    return days.map((day, idx) => {
      const info = people[idx]!;
      const sureAway = info.off.length + info.away.length;
      const askedCount = info.asked.length;
      const available = activeStaffCount - sureAway;
      const availPct = Math.round((available / activeStaffCount) * 100);
      const nightAway = night?.away[idx]?.size ?? 0;
      const nightShort =
        night !== null &&
        night.total > 0 &&
        (night.total - nightAway === 0 || nightAway / night.total >= 0.5);
      const tone: "ok" | "warn" | "danger" =
        availPct <= 65 || (night !== null && night.total - nightAway === 0)
          ? "danger"
          : availPct <= 80 || nightShort
            ? "warn"
            : "ok";
      return {
        date: day.date,
        title: `${day.label}: ${shiftShare(available, activeStaffCount)} available (${sureAway} away${askedCount ? `, ${askedCount} requested` : ""})`,
        availPct,
        tone,
      };
    });
  }, [people, activeStaffCount, days, night]);

  return (
    <div className="off-calendar">
      {dragRange && <DragPill range={dragRange} />}
      <div className="visually-hidden" aria-live="polite">
        {range && `Selected ${rangeText(...selectedDates(range))}`}
      </div>
      <div
        ref={tableRef}
        className="off-scroll"
        role="region"
        aria-label="Time off calendar"
        data-days={days.length}
        style={
          {
            "--days": days.length,
            "--staff": Math.max(1, staff.length),
          } as CSSProperties
        }
      >
        <table
          className={`off-table${dragRange ? " is-dragging" : ""}`}
          role="grid"
          aria-label="Time off by person and day"
          aria-multiselectable="true"
          aria-describedby="off-keys"
        >
          <colgroup>
            <col className="off-name-col" />
            {days.map((day) => (
              <col key={day.date} />
            ))}
          </colgroup>
          <thead>
            <tr className="off-month-row">
              <th scope="col" className="off-corner off-month-corner">
                {activeStaffCount > 0 ? `${activeStaffCount} active` : ""}
              </th>
              {monthSpans.map((m) => (
                <th
                  key={m.key}
                  scope="colgroup"
                  colSpan={m.span}
                  className="off-month-head"
                >
                  {m.label}
                </th>
              ))}
            </tr>
            <tr className="off-day-row">
              <th scope="col" className="off-corner">
                <input
                  ref={searchInput}
                  type="search"
                  aria-label="Find staff"
                  placeholder="Find staff"
                  value={search}
                  onChange={(event) => onSearch(event.target.value)}
                />
              </th>
              {days.map((day) => {
                const weekdayText = tight
                  ? shortWeekdays[day.weekday]!.charAt(0)
                  : shortWeekdays[day.weekday];
                return (
                  <th
                    key={day.date}
                    scope="col"
                    className={day.className}
                    aria-label={day.longLabel}
                    title={day.label}
                  >
                    <span>{weekdayText}</span>
                    <b>{Number(day.date.slice(8))}</b>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody
            onKeyDown={(event) => {
              keys.navigate(event);
              // Escape clears the keyboard range. Also cancel the mouse
              // range so releasing the button cannot reopen the chooser.
              if (dragRange && event.key === "Escape") setDragRange(null);
            }}
          >
            {staff.map((person) => (
              <PersonRow
                key={person.id}
                person={person}
                days={days}
                own={bars?.get(person.id) ?? NO_BARS}
                shifts={shifts.get(person.id)}
                activeDate={
                  activeEmployee === person.id ? activeDate : undefined
                }
                selection={
                  selection?.employeeId === person.id ? selection : null
                }
                dragRange={
                  dragRange?.employeeId === person.id ? dragRange : null
                }
                selectedId={
                  selectedEmployeeId === person.id ? selectedId : null
                }
                highlighted={highlightedId === person.id}
                setDragRange={setDragRange}
                select={selectCell}
                onAdd={add}
                onOpen={open}
              />
            ))}
            {staff.length === 0 && (
              <tr>
                <td colSpan={days.length + 1} className="off-no-staff">
                  No staff match.{" "}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      onShowAll();
                      // This button goes away with the filters.
                      searchInput.current?.focus();
                    }}
                  >
                    Show everyone
                  </button>
                </td>
              </tr>
            )}
          </tbody>
          <tfoot ref={awayFootRef}>
            <tr {...away} className="off-away-row">
              <th scope="row">Away or asked</th>
              {days.map((day, i) => {
                const floor = floorStats?.[i];
                return (
                  <td key={day.date} className={day.className}>
                    {people && (
                      <AwayButton
                        dayLabel={day.longLabel}
                        people={people[i]!}
                        most={most}
                        tone={floor?.tone ?? "ok"}
                        detail={
                          floor
                            ? `${floor.title}. ${dayDetails?.[i] ?? ""}`
                            : (dayDetails?.[i] ?? "")
                        }
                        pressed={i === chosen}
                        onPress={() => toggleSummary(day.date)}
                      />
                    )}
                  </td>
                );
              })}
            </tr>
            {night && <NightRow days={days} night={night} names={list} />}
          </tfoot>
        </table>
      </div>
      {chosen >= 0 &&
        people?.[chosen] &&
        (() => {
          const day = days[chosen];
          const info = people[chosen];
          const nightAway = night?.away[chosen];
          if (!day || !info) return null;
          const totalAway =
            info.off.length + info.away.length + info.asked.length;
          return (
            <div
              ref={summaryCard}
              className="off-day-card"
              role="dialog"
              aria-label={`Day summary for ${day.longLabel}`}
              style={
                summaryPos
                  ? { left: summaryPos.left, top: summaryPos.top }
                  : undefined
              }
            >
              <div className="off-day-card-head">
                <div className="cluster">
                  <strong>{day.longLabel}</strong>
                  <span className="tag">{totalAway} away or asked</span>
                  {night && nightAway && (
                    <span
                      className={`tag${nightAway.size > 0 ? " tag-warn" : " tag-ok"}`}
                    >
                      Night bench: {night.total - nightAway.size}/{night.total}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-quiet modal-close-btn"
                  aria-label="Close day summary"
                  title="Close (Esc)"
                  onClick={closeSummary}
                >
                  <CloseIcon />
                </button>
              </div>
              <div className="off-day-card-body">
                {info.off.length > 0 && (
                  <p>
                    <b>Approved off:</b> {renderPeopleLinks(info.off)}
                  </p>
                )}
                {info.away.length > 0 && (
                  <p>
                    <b>Cannot work:</b> {renderPeopleLinks(info.away)}
                  </p>
                )}
                {info.asked.length > 0 && (
                  <p>
                    <b>Requested:</b> {renderPeopleLinks(info.asked)}
                  </p>
                )}
                {totalAway === 0 && <p>Nobody is away on this day.</p>}
                {night && nightAway && nightAway.size > 0 && (
                  <p>
                    <b>Night staff away:</b> {renderPeopleLinks([...nightAway])}
                  </p>
                )}
              </div>
            </div>
          );
        })()}
      <div className="off-below">
        <div className="off-inline-legend" aria-label="Core calendar marks">
          <span>
            <span className="off-swatch is-off" aria-hidden="true" /> Off
          </span>
          <span>
            <span className="off-swatch is-asked" aria-hidden="true" /> Asked
          </span>
          <span>
            <span className="off-swatch is-away" aria-hidden="true" /> Away
          </span>
          <span>
            <span className="off-swatch is-can" aria-hidden="true" /> Available
          </span>
          {notice && <span className="off-hint">{notice}</span>}
        </div>
        <div className="off-keys">
          <Popover
            label="Keys & more"
            className="btn btn-sm btn-quiet"
            align="right"
            panelLabel="Calendar legend and keyboard shortcuts"
            panelRole="group"
            panelClassName="off-keys-popover"
          >
            <ul className="off-legend-list" aria-label="What the marks mean">
              <li>
                <span className="off-swatch is-off" aria-hidden="true" />{" "}
                Approved time off (✓)
              </li>
              <li>
                <span className="off-swatch is-asked" aria-hidden="true" />{" "}
                Requested time off (?)
              </li>
              <li>
                <span className="off-swatch is-away" aria-hidden="true" />{" "}
                Unavailable (–) / Hard block (⊘)
              </li>
              <li>
                <span className="off-swatch is-can" aria-hidden="true" />{" "}
                Available (+) / Preferred (★)
              </li>
              <li>
                <span className="off-swatch is-denied" aria-hidden="true" />{" "}
                Denied (✕)
              </li>
              {partial && (
                <li>
                  <span
                    className="off-swatch is-away is-part"
                    aria-hidden="true"
                  />{" "}
                  Partial-day entry
                </li>
              )}
              <li>
                <span className="off-legend-shifts" aria-hidden="true">
                  {TIMES_OF_DAY.map((time) => (
                    <i key={time} className={timeOfDayClass[time]} />
                  ))}
                </span>{" "}
                Scheduled shift
              </li>
            </ul>
            <p id="off-keys" className="fine-print">
              Arrow keys move between days. Shift+Arrow selects a range, Enter
              adds. F2 enters day items, Escape returns.
            </p>
          </Popover>
        </div>
      </div>
    </div>
  );
}

function AwayButton({
  dayLabel,
  people: { off, away, asked },
  most,
  tone,
  detail,
  pressed,
  onPress,
}: {
  dayLabel: string;
  people: DayPeople;
  /** The largest number of people on one day, which fills the row. */
  most: number;
  tone: "ok" | "warn" | "danger";
  detail: string;
  pressed: boolean;
  onPress: () => void;
}) {
  const sure = off.length + away.length;
  const total = sure + asked.length;
  return (
    <button
      type="button"
      className={`off-count${tone !== "ok" ? ` is-${tone}` : ""}`}
      tabIndex={-1}
      aria-pressed={pressed}
      aria-label={`${dayLabel}: ${sure ? `${plural(sure, "person", "people")} away` : "nobody away"}${asked.length ? `, ${asked.length} requested time off` : ""}`}
      title={detail}
      onClick={onPress}
    >
      {total > 0 && (
        <>
          <b>{total}</b>
          <span
            className="off-stack"
            style={{ "--most": most } as CSSProperties}
          >
            {asked.length > 0 && (
              <i
                className="is-asked"
                style={{ "--count": asked.length } as CSSProperties}
              />
            )}
            {sure > 0 && <i style={{ "--count": sure } as CSSProperties} />}
          </span>
        </>
      )}
    </button>
  );
}

const NightRow = memo(function NightRow({
  days,
  night: { total, away },
  names,
}: {
  days: readonly CalendarDay[];
  night: NightStaff;
  names: (ids: readonly string[]) => string;
}) {
  return (
    <tr className="off-night-row">
      <th scope="row">Night staff here</th>
      {days.map((day, index) => {
        const gone = away[index]!;
        return (
          <td
            key={day.date}
            className={day.className}
            title={`${rangeText(day.date, day.date)}: ${total - gone.size} of ${total} night staff here${gone.size ? `. Away: ${names([...gone])}` : ""}`}
          >
            <span className={`fill-count${gone.size ? " is-short" : ""}`}>
              {total - gone.size}/{total}
            </span>
          </td>
        );
      })}
    </tr>
  );
});

// Arrow keys and dragging only change the rows with the cursor or selection.
const PersonRow = memo(function PersonRow({
  person,
  days,
  own,
  shifts,
  activeDate,
  selection,
  dragRange,
  selectedId,
  highlighted,
  setDragRange,
  select,
  onAdd,
  onOpen,
}: {
  person: Employee;
  days: readonly CalendarDay[];
  own: PersonBars;
  shifts: ShiftsByDate | undefined;
  /** The row's tab stop: a date, null for the name, or undefined. */
  activeDate: string | null | undefined;
  selection: Selection | null;
  dragRange: Selection | null;
  selectedId: string | null;
  highlighted: boolean;
  setDragRange: Dispatch<SetStateAction<Selection | null>>;
  select: (employee: string, date: string | null) => void;
  onAdd: (
    employee: string,
    from: string,
    to: string,
    point?: { x: number; y: number },
  ) => void;
  onOpen: (bar: Bar) => void;
}) {
  const [first, last]: [string, string] = selection
    ? selectedDates(selection)
    : ["", ""];
  return (
    <tr
      data-person={person.id}
      className={highlighted ? "is-highlighted" : undefined}
      style={{ "--lanes": own.lanes } as CSSProperties}
    >
      <th scope="row" title={person.display_name}>
        <Link
          to={`/employees?employee=${encodeURIComponent(person.id)}${person.archived_at ? "&show=archived" : ""}`}
          tabIndex={activeDate === null ? 0 : -1}
          onFocus={() => {
            if (activeDate !== null) select(person.id, null);
          }}
        >
          {person.display_name}
        </Link>
      </th>
      {days.map((day, column) => {
        const { date } = day;
        const chosen = date >= first && date <= last;
        const bars = own.bars.filter(
          (bar) => bar.from <= column && column <= bar.to,
        );
        const working = shifts?.get(date) ?? [];
        const shiftLabels = working.map(shiftText);
        return (
          <td
            key={date}
            className={chosen ? `${day.className} is-chosen` : day.className}
            tabIndex={activeDate === date ? 0 : -1}
            aria-selected={chosen}
            aria-label={[
              `${person.display_name}, ${day.label}`,
              ...bars.map(
                (bar) =>
                  `${barWord(bar)}, ${entryHoursOnDate(bar.entry, date).toLowerCase()}`,
              ),
              ...shiftLabels.map((label) => `Works ${label}`),
            ].join(". ")}
            title={shiftLabels.join(", ") || undefined}
            onFocus={(event) => {
              if (event.target === event.currentTarget && activeDate !== date)
                select(person.id, date);
            }}
            onMouseDown={(event) => {
              if (
                event.button !== 0 ||
                (event.target as HTMLElement).closest("button")
              )
                return;
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
              select(person.id, date);
              setDragRange({
                employeeId: person.id,
                anchorDate: date,
                hoverDate: date,
              });
            }}
            onMouseEnter={() => {
              if (dragRange)
                setDragRange((range) =>
                  range && range.hoverDate !== date
                    ? { ...range, hoverDate: date }
                    : range,
                );
            }}
            onMouseUp={(event) => {
              if (event.button !== 0 || !dragRange) return;
              const point = { x: event.clientX, y: event.clientY + 8 };
              // Let the trailing click finish. WebView2 otherwise treats it
              // as a click outside the new dialog.
              requestAnimationFrame(() =>
                onAdd(person.id, dragRange.anchorDate, date, point),
              );
            }}
          >
            {bars.map((bar) =>
              bar.from === column ? (
                <EntryBar
                  key={bar.entry.id}
                  bar={bar}
                  name={person.display_name}
                  selected={bar.entry.id === selectedId}
                  onOpen={onOpen}
                />
              ) : null,
            )}
            {working.length > 0 && (
              <span className="off-shifts" aria-hidden="true">
                {working.slice(0, SHIFT_MARKS).map((shift) => (
                  <i
                    key={shift.id}
                    className={timeOfDayClass[timeOfDayOf(shift)]}
                  />
                ))}
              </span>
            )}
          </td>
        );
      })}
    </tr>
  );
});

/** Shown in place of the word on a bar too narrow for it. */
const barMark = { off: "✓", asked: "?", denied: "✕", away: "–", can: "+" };

function EntryBar({
  bar,
  name,
  selected,
  onOpen,
}: {
  bar: Bar;
  name: string;
  selected: boolean;
  onOpen: (bar: Bar) => void;
}) {
  const { entry, kind } = bar;
  const isHardBlock =
    "entry_type" in entry && entry.entry_type === "hard_block";
  const isPreferred = "entry_type" in entry && entry.entry_type === "preferred";
  const text = `${name}, ${entryText(entry)}`;
  return (
    <button
      type="button"
      tabIndex={-1}
      className={[
        `off-bar is-${kind}`,
        isHardBlock ? "is-hard" : "",
        isPreferred ? "is-preferred" : "",
        entry.is_full_day ? "" : "is-part",
        bar.startsBefore ? "is-from-before" : "",
        bar.endsAfter ? "is-until-after" : "",
        selected ? "is-marked" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={
        { "--span": bar.to - bar.from + 1, "--lane": bar.lane } as CSSProperties
      }
      data-from={bar.from}
      data-to={bar.to}
      data-entry={entry.id}
      aria-label={text}
      title={text}
      onClick={() => onOpen(bar)}
    >
      <span className="off-bar-word">{barWord(bar)}</span>
      {!entry.is_full_day && (
        <span className="off-bar-hours">
          {entryHours(entry).replace(" overnight", "")}
        </span>
      )}
      <span className="off-bar-mark">
        {isHardBlock ? "⊘" : isPreferred ? "★" : barMark[kind]}
      </span>
    </button>
  );
}
