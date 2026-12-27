import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import type { AssignmentIndex } from "../lib/board";
import { firstEscape } from "../lib/dialogFocus";
import { employmentLabels, type EmploymentType } from "../lib/employees";
import {
  fairnessTable,
  isUnderMinimum,
  sortFairness,
  type FairnessColumn,
  type FairnessDay,
  type FairnessPerson,
} from "../lib/fairnessTable";
import { scheduleDays, type PeriodWeeks } from "../lib/periods";
import type { Assignment } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { foldSearchText, plural } from "../lib/text";
import { TIMES_OF_DAY, timeOfDayClass, timeOfDayTitle } from "../lib/timeOfDay";
import { FairnessTableRow } from "./FairnessTableRow";
import { useApprovedTimeOff } from "./useAvailabilityOverlay";

const none: readonly Assignment[] = [];

type Group = "all" | EmploymentType;
type LoadFilter = "all" | "under_min" | "overtime" | "top_load";

const groupOrder: readonly EmploymentType[] = ["full_time", "part_time", "prn"];

/** For one week, two weeks and so on. */
const periodTitles = [
  "The week",
  "The two weeks",
  "The three weeks",
  "The four weeks",
  "The five weeks",
  "The six weeks",
];

// The largest count first; people furthest below their minimum or preference
// first.
const startsAscending: Record<FairnessColumn, boolean> = {
  name: true,
  hours: true,
  weekends: false,
  evenings: false,
  nights: false,
  preferred: true,
};

const columnHelp: Record<FairnessColumn, string> = {
  name: "Choose a column heading to compare people.",
  hours:
    "Paid hours on these dates, next to the same share of each person’s minimum.",
  weekends:
    "Shifts on a Saturday or Sunday. A dash means the person does not work weekends.",
  evenings:
    "Evening shifts on these dates. A dash means the person does not work evenings.",
  nights:
    "Shifts with “Count as a night shift” on. A dash means the person does not work nights.",
  preferred:
    "Shifts at the time of day the person prefers. A dash means there is nothing to compare.",
};

export function FairnessView({
  roster,
  neighborShifts = none,
  policy,
  startDate,
  endDate,
  weeks,
  firstDate = startDate,
  lastDate = endDate,
  filterText,
  onFilterChange,
  filterInputRef,
  matchingStaff,
  exactStaffId,
  onOpenAnalytics,
  onSelectStaff,
  onSelectShift,
}: {
  roster: AssignmentIndex;
  /** Shifts of the schedules before and after this one. */
  neighborShifts?: readonly Assignment[] | undefined;
  policy: SchedulingPolicy;
  startDate: string;
  endDate: string;
  /** The chosen length. Fewer weeks are shown when there are not that many. */
  weeks?: PeriodWeeks | undefined;
  /** The dates shown and counted; the whole schedule when left out. */
  firstDate?: string | undefined;
  lastDate?: string | undefined;
  filterText: string;
  onFilterChange?: ((text: string) => void) | undefined;
  filterInputRef?: RefObject<HTMLInputElement | null> | undefined;
  matchingStaff: ReadonlySet<string> | null;
  exactStaffId: string | null;
  onOpenAnalytics: () => void;
  onSelectStaff: (person: FairnessPerson) => void;
  onSelectShift?: ((shift: Assignment) => void) | undefined;
}) {
  const [column, setColumn] = useState<FairnessColumn>("weekends");
  const [ascending, setAscending] = useState(startsAscending.weekends);
  const [group, setGroup] = useState<Group>("all");
  const [loadFilter, setLoadFilter] = useState<LoadFilter>("all");
  const [showMosaicOverride, setShowMosaicOverride] = useState<boolean | null>(
    null,
  );
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const everyone = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const restoreFocus = () => {
    (everyone.current ?? headingRef.current)?.focus();
  };

  const toggleExpand = useCallback((id: string) => {
    setExpandedId((cur) => (cur === id ? null : id));
  }, []);

  const dates = useMemo(
    () => scheduleDays(firstDate, lastDate),
    [firstDate, lastDate],
  );
  const table = useMemo(
    () =>
      fairnessTable(roster, neighborShifts, policy, dates, startDate, endDate),
    [roster, neighborShifts, policy, dates, startDate, endDate],
  );
  const overlay = useApprovedTimeOff(dates);
  const strip = useMemo(() => {
    const rows: FairnessDay[][] = [];
    for (let i = 0; i < table.days.length; i += 7)
      rows.push(table.days.slice(i, i + 7));
    return rows;
  }, [table.days]);
  const showStrip = showMosaicOverride ?? strip.length <= 2;

  const query = foldSearchText(filterText.trim());
  const groupPeople = useMemo(
    () =>
      table.people.filter((p) => group === "all" || p.employmentType === group),
    [table.people, group],
  );
  const basePeople = useMemo(
    () =>
      groupPeople.filter((p) =>
        exactStaffId
          ? p.employeeId === exactStaffId
          : !query ||
            matchingStaff?.has(p.employeeId) ||
            foldSearchText(p.displayName).includes(query),
      ),
    [groupPeople, query, matchingStaff, exactStaffId],
  );
  const cohortInfo = useMemo(() => {
    const range = (vals: (number | null)[]) => {
      const nums = vals.filter((v): v is number => v !== null);
      if (!nums.length) return { min: 0, max: 0, text: "—" };
      const min = Math.min(...nums);
      const max = Math.max(...nums);
      return { min, max, text: min === max ? String(max) : `${min}–${max}` };
    };
    const weekends = range(groupPeople.map((p) => p.weekends));
    const nights = range(groupPeople.map((p) => p.nights));
    const isTopLoad = (p: FairnessPerson) =>
      (weekends.max - weekends.min >= 2 && p.weekends === weekends.max) ||
      (nights.max - nights.min >= 2 && p.nights === nights.max);
    return {
      weekendsText: weekends.text,
      nightsText: nights.text,
      underMinCount: groupPeople.filter((p) => isUnderMinimum(p.minimum))
        .length,
      inOtCount: groupPeople.filter((p) => p.overtimeMinutes > 0).length,
      topLoadCount: groupPeople.filter(isTopLoad).length,
      isTopLoad,
    };
  }, [groupPeople]);

  const people = useMemo(() => {
    const filtered =
      loadFilter === "under_min"
        ? basePeople.filter((p) => isUnderMinimum(p.minimum))
        : loadFilter === "overtime"
          ? basePeople.filter((p) => p.overtimeMinutes > 0)
          : loadFilter === "top_load"
            ? basePeople.filter(cohortInfo.isTopLoad)
            : basePeople;
    return sortFairness(filtered, column, ascending);
  }, [basePeople, loadFilter, cohortInfo, column, ascending]);

  const fullWeeksCount = useMemo(
    () =>
      strip.filter((week) => week.filter((d) => d.counted).length === 7).length,
    [strip],
  );
  const columnStats = useMemo(() => {
    const calc = (values: (number | null)[]) => {
      const nums = values
        .filter((v): v is number => v !== null)
        .sort((a, b) => a - b);
      const max = nums.length ? Math.max(1, nums[nums.length - 1]!) : 1;
      const min = nums.length ? nums[0]! : 0;
      const mid = Math.floor(nums.length / 2);
      const median =
        nums.length === 0
          ? 0
          : nums.length % 2 === 1
            ? nums[mid]!
            : (nums[mid - 1]! + nums[mid]!) / 2;
      return { min, max, median };
    };
    const otCapMinutes =
      policy.weeklyOvertimeThresholdMinutes * Math.max(1, fullWeeksCount);
    let cohortMaxMinutes = Math.max(1, otCapMinutes);
    for (const p of groupPeople) {
      if (p.minutes > cohortMaxMinutes) cohortMaxMinutes = p.minutes;
      if (p.minimum?.hours && p.minimum.goal > cohortMaxMinutes)
        cohortMaxMinutes = p.minimum.goal;
    }
    return {
      weekends: calc(groupPeople.map((p) => p.weekends)),
      evenings: calc(groupPeople.map((p) => p.evenings)),
      nights: calc(groupPeople.map((p) => p.nights)),
      otCapMinutes,
      cohortMaxMinutes,
    };
  }, [groupPeople, policy.weeklyOvertimeThresholdMinutes, fullWeeksCount]);

  const groups = groupOrder
    .map((type) => ({
      type,
      count: table.people.filter((p) => p.employmentType === type).length,
    }))
    .filter((g) => g.count > 0);

  function sortBy(next: FairnessColumn) {
    setAscending(next === column ? !ascending : startsAscending[next]);
    setColumn(next);
  }

  function header(id: FairnessColumn, label: string, sub?: string) {
    const active = column === id;
    return (
      <th
        scope="col"
        className={active ? "is-on" : undefined}
        aria-sort={active ? (ascending ? "ascending" : "descending") : "none"}
      >
        <button type="button" title={columnHelp[id]} onClick={() => sortBy(id)}>
          <span>
            {label}
            <span
              aria-hidden="true"
              className={`fairness-caret${active ? "" : " is-idle"}`}
            >
              {active ? (ascending ? "↑" : "↓") : "↕"}
            </span>
          </span>
          {sub && <small>{sub}</small>}
        </button>
      </th>
    );
  }

  const colSpan = showStrip ? 7 : 6;

  return (
    <div className="fairness-view" data-weeks={Math.min(strip.length, 6)}>
      <div className="fairness-summary-bar">
        <div className="fairness-head-left">
          <h2 ref={headingRef} tabIndex={-1} className="fairness-heading">
            Workload &amp; fairness
          </h2>
          <span className="fine-print">
            {plural(people.length, "person", "people")} shown
            {group !== "all" ? ` · ${employmentLabels[group]}` : ""}
          </span>
        </div>
        <div
          className="fairness-metrics-inline"
          role="region"
          aria-label="Cohort summary"
        >
          <span>
            Weekends <b>{cohortInfo.weekendsText}</b>
          </span>
          <span>
            Nights <b>{cohortInfo.nightsText}</b>
          </span>
          <button
            type="button"
            className={`pill${loadFilter === "under_min" ? " is-selected" : ""}${cohortInfo.underMinCount > 0 ? " is-warn" : ""}`}
            aria-pressed={loadFilter === "under_min"}
            onClick={() =>
              setLoadFilter((cur) =>
                cur === "under_min" ? "all" : "under_min",
              )
            }
          >
            Under min <b>{cohortInfo.underMinCount}</b>
          </button>
          <button
            type="button"
            className={`pill${loadFilter === "overtime" ? " is-selected" : ""}${cohortInfo.inOtCount > 0 ? " is-danger" : ""}`}
            aria-pressed={loadFilter === "overtime"}
            onClick={() =>
              setLoadFilter((cur) => (cur === "overtime" ? "all" : "overtime"))
            }
          >
            In OT <b>{cohortInfo.inOtCount}</b>
          </button>
          {(loadFilter === "top_load" || cohortInfo.topLoadCount > 0) && (
            <button
              type="button"
              className={`pill${loadFilter === "top_load" ? " is-selected" : ""}`}
              aria-pressed={loadFilter === "top_load"}
              title="Staff at the top of weekend or night load where the group spread is at least 2"
              onClick={() =>
                setLoadFilter((cur) =>
                  cur === "top_load" ? "all" : "top_load",
                )
              }
            >
              Top nights/wknds <b>{cohortInfo.topLoadCount}</b>
            </button>
          )}
        </div>
      </div>
      <div className="fairness-tools">
        {onFilterChange && (
          <input
            ref={filterInputRef}
            type="search"
            className="board-filter-input"
            aria-label="Find staff"
            placeholder="Find staff (/)"
            value={filterText}
            onChange={(e) => onFilterChange(e.target.value)}
            onKeyDown={(e) => {
              if (!firstEscape(e.nativeEvent)) return;
              if (filterText) {
                e.preventDefault();
                e.stopPropagation();
                onFilterChange("");
              } else {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.blur();
              }
            }}
          />
        )}
        {groups.length > 1 && (
          <div className="segmented" role="group" aria-label="Who is shown">
            <button
              ref={everyone}
              type="button"
              aria-pressed={group === "all"}
              onClick={() => setGroup("all")}
            >
              All {table.people.length}
            </button>
            {groups.map(({ type, count }) => (
              <button
                key={type}
                type="button"
                aria-pressed={group === type}
                onClick={() => setGroup(type)}
              >
                {employmentLabels[type]} {count}
              </button>
            ))}
          </div>
        )}
        {strip.length > 2 && (
          <button
            type="button"
            className="btn btn-sm"
            aria-pressed={showStrip}
            onClick={() => setShowMosaicOverride(!showStrip)}
          >
            {showStrip ? "Hide daily strip" : "Show daily strip"}
          </button>
        )}
        {showStrip && (
          <span className="fairness-legend" aria-hidden="true">
            {TIMES_OF_DAY.map((time) => (
              <span key={time}>
                <i className={timeOfDayClass[time]} />
                {timeOfDayTitle[time]}
              </span>
            ))}
            <span>
              <i className="hatch-off" />
              Off
            </span>
          </span>
        )}
        <button
          type="button"
          className="btn btn-sm push"
          aria-haspopup="dialog"
          onClick={onOpenAnalytics}
        >
          History &amp; analytics…
        </button>
      </div>
      {overlay.error && (
        <p className="notice notice-warn" role="alert">
          Time off could not be loaded, so days off are not marked.{" "}
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              overlay.reload();
              restoreFocus();
            }}
          >
            Try again
          </button>
        </p>
      )}
      <div className="fairness-table-wrap">
        <table className="fairness-table">
          <caption className="visually-hidden">
            Shifts, hours, weekends, evenings, nights and preferred time of day
            for each person
          </caption>
          <thead>
            <tr>
              {header("name", "Name")}
              {showStrip && (
                <th scope="col" className="fairness-strip-head">
                  <span>
                    {(weeks && periodTitles[strip.length - 1]) ??
                      "The whole schedule"}
                  </span>
                </th>
              )}
              {header("hours", "Hours", "of the minimum")}
              {header(
                "weekends",
                "Weekends",
                plural(table.weekendDays, "weekend day"),
              )}
              {header(
                "evenings",
                "Evenings",
                table.eveningStarts ? `start ${table.eveningStarts}` : "none",
              )}
              {header(
                "nights",
                "Nights",
                `${plural(table.nightStaff, "person", "people")} can`,
              )}
              {header("preferred", "Preferred", "time of day")}
            </tr>
          </thead>
          <tbody>
            {people.map((person) => (
              <FairnessTableRow
                key={person.employeeId}
                person={person}
                weeks={strip}
                showStrip={showStrip}
                timeOff={overlay.byPerson.get(person.employeeId)}
                column={column}
                columnStats={columnStats}
                expanded={expandedId === person.employeeId}
                onToggleExpand={toggleExpand}
                onSelect={onSelectStaff}
                onSelectShift={onSelectShift}
              />
            ))}
            {people.length === 0 && (
              <tr className="is-empty">
                <td colSpan={colSpan}>
                  {table.people.length
                    ? "Nobody matches the current filters. "
                    : "There are no active staff yet."}
                  {table.people.length > 0 && (
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => {
                        onFilterChange?.("");
                        setGroup("all");
                        setLoadFilter("all");
                        restoreFocus();
                      }}
                    >
                      Show everyone
                    </button>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
