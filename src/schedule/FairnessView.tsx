import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import type { AssignmentIndex } from "../lib/board";
import { employmentLabels, type EmploymentType } from "../lib/employees";
import {
  fairnessHeading,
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
  const [outliersOnly, setOutliersOnly] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const tableWrapRef = useRef<HTMLDivElement>(null);
  // Takes the focus from buttons that go away when pressed. In the filter box,
  // one-key shortcuts would be typed instead.
  const everyone = useRef<HTMLButtonElement>(null);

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

  const query = foldSearchText(filterText.trim());
  const basePeople = useMemo(
    () =>
      table.people.filter(
        (p) =>
          (group === "all" || p.employmentType === group) &&
          (exactStaffId
            ? p.employeeId === exactStaffId
            : !query ||
              matchingStaff?.has(p.employeeId) ||
              foldSearchText(p.displayName).includes(query)),
      ),
    [table.people, group, query, matchingStaff, exactStaffId],
  );
  const spreadStats = useMemo(() => {
    const range = (vals: (number | null)[]) => {
      const nums = vals.filter((v): v is number => v !== null);
      if (!nums.length) return { min: 0, max: 0, text: "—" };
      const min = Math.min(...nums);
      const max = Math.max(...nums);
      return { min, max, text: min === max ? String(max) : `${min}–${max}` };
    };
    const weekends = range(basePeople.map((p) => p.weekends));
    const nights = range(basePeople.map((p) => p.nights));
    const underMin = basePeople.filter((p) => isUnderMinimum(p.minimum)).length;
    const inOt = basePeople.filter((p) => p.overtimeMinutes > 0).length;
    const isOutlier = (p: FairnessPerson) =>
      p.overtimeMinutes > 0 ||
      isUnderMinimum(p.minimum) ||
      (weekends.max - weekends.min >= 2 && p.weekends === weekends.max) ||
      (nights.max - nights.min >= 2 && p.nights === nights.max);
    const outlierCount = basePeople.filter(isOutlier).length;
    return { weekends, nights, underMin, inOt, isOutlier, outlierCount };
  }, [basePeople]);

  const people = useMemo(
    () =>
      sortFairness(
        outliersOnly ? basePeople.filter(spreadStats.isOutlier) : basePeople,
        column,
        ascending,
      ),
    [basePeople, outliersOnly, spreadStats, column, ascending],
  );
  const heading = useMemo(
    () => fairnessHeading(people, column, table.people),
    [people, column, table.people],
  );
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
      const mid = Math.floor(nums.length / 2);
      const median =
        nums.length === 0
          ? 0
          : nums.length % 2 === 1
            ? nums[mid]!
            : (nums[mid - 1]! + nums[mid]!) / 2;
      return { max, median };
    };
    return {
      weekends: calc(people.map((p) => p.weekends)),
      evenings: calc(people.map((p) => p.evenings)),
      nights: calc(people.map((p) => p.nights)),
      otCapMinutes:
        policy.weeklyOvertimeThresholdMinutes * Math.max(1, fullWeeksCount),
    };
  }, [people, policy.weeklyOvertimeThresholdMinutes, fullWeeksCount]);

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
            <span aria-hidden="true" className="fairness-caret">
              {active ? (ascending ? "↑" : "↓") : ""}
            </span>
          </span>
          {sub && <small>{sub}</small>}
        </button>
      </th>
    );
  }

  return (
    // Six weeks have the smallest cells; longer schedules use them too.
    <div className="fairness-view" data-weeks={Math.min(strip.length, 6)}>
      <div className="fairness-summary-bar">
        <h2 className="fairness-heading">{heading}</h2>
        <div
          className="fairness-metrics-inline"
          role="region"
          aria-label="Fairness summary"
        >
          <span>
            Weekends <b>{spreadStats.weekends.text}</b>
          </span>
          <span>
            Nights <b>{spreadStats.nights.text}</b>
          </span>
          <span className={spreadStats.underMin > 0 ? "is-warn" : undefined}>
            Under min <b>{spreadStats.underMin}</b>
          </span>
          <span className={spreadStats.inOt > 0 ? "is-danger" : undefined}>
            In OT <b>{spreadStats.inOt}</b>
          </span>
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
          />
        )}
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
        {(outliersOnly || spreadStats.outlierCount > 0) && (
          <button
            type="button"
            className={`btn btn-sm${outliersOnly ? " btn-primary" : ""}`}
            aria-pressed={outliersOnly}
            title="Show only staff in weekly overtime, under minimum, or at the top of weekend/night load"
            onClick={() => {
              setOutliersOnly((v) => !v);
              if (spreadStats.outlierCount === 0) everyone.current?.focus();
            }}
          >
            Outliers ({spreadStats.outlierCount})
          </button>
        )}
        <button type="button" className="btn btn-sm" onClick={onOpenAnalytics}>
          History &amp; analytics…
        </button>
      </div>
      {overlay.error && (
        <p className="notice notice-warn">
          Time off could not be loaded, so days off are not marked.{" "}
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              overlay.reload();
              everyone.current?.focus();
            }}
          >
            Try again
          </button>
        </p>
      )}
      <div className="fairness-table-wrap" ref={tableWrapRef}>
        <table className="fairness-table">
          <caption className="visually-hidden">
            Shifts, hours, weekends, evenings, nights and preferred time of day
            for each person
          </caption>
          <thead>
            <tr>
              {header("name", "Name")}
              <th scope="col" className="fairness-strip-head">
                <span>
                  {(weeks && periodTitles[strip.length - 1]) ??
                    "The whole schedule"}
                </span>
                <small>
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
                </small>
              </th>
              {header("hours", "Hours", "of the minimum")}
              {header(
                "weekends",
                "Weekend shifts",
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
                <td colSpan={7}>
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
                        setOutliersOnly(false);
                        everyone.current?.focus();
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
