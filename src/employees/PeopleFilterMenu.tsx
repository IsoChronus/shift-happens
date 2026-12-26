import type { EmploymentType, HolidayGroup } from "../lib/employees";
import type { RecordFilter } from "../lib/records";
import { Popover } from "../Popover";
import {
  activeFilterCount,
  everyone,
  type PeopleCounts,
  type PeopleFilters,
} from "./peopleFilters";
import { typeChoices } from "./sentences";

const statusChoices: readonly (readonly [RecordFilter, string])[] = [
  ["current", "Current (active and inactive)"],
  ["active", "Active"],
  ["inactive", "Inactive"],
  ["archived", "Archived"],
  ["all", "All (including archived)"],
];

export function PeopleFilterMenu({
  filters,
  counts,
  disabled,
  activeOnly = false,
  showHolidayGroup = true,
  onChange,
}: {
  filters: PeopleFilters;
  /** Null while the list is not known. */
  counts: PeopleCounts | null;
  disabled: boolean;
  /** The role matrix shows active people only. */
  activeOnly?: boolean;
  /** Hide when the main toolbar already displays holiday group pills. */
  showHolidayGroup?: boolean;
  onChange: (filters: PeopleFilters) => void;
}) {
  const of = (count: number | undefined) =>
    count === undefined ? "" : ` (${count})`;
  const check = (
    key: "nights" | "weekends" | "entered",
    text: string,
    count: number | undefined,
  ) => (
    <label className="person-check">
      <input
        type="checkbox"
        checked={filters[key]}
        onChange={(event) =>
          onChange({ ...filters, [key]: event.target.checked })
        }
      />
      <span>
        {text}
        {of(count)}
      </span>
    </label>
  );
  const count = activeFilterCount(filters, activeOnly);
  const on = count > 0;
  return (
    <Popover
      label={on ? `Filter (${count})` : "Filter"}
      className={`btn${on ? " is-on" : ""}`}
      disabled={disabled}
      panelLabel="Filter people"
      panelClassName="people-filter"
    >
      {!activeOnly && (
        <label className="field-group">
          <span className="field-label">Show</span>
          <select
            value={filters.status}
            onChange={(event) =>
              onChange({
                ...filters,
                status: event.target.value as RecordFilter,
              })
            }
          >
            {statusChoices.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field-group">
        <span className="field-label">Type</span>
        <select
          value={filters.type}
          onChange={(event) =>
            onChange({
              ...filters,
              type: event.target.value as EmploymentType | "all",
            })
          }
        >
          <option value="all">All types{of(counts?.total)}</option>
          {typeChoices.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
              {of(counts?.[value])}
            </option>
          ))}
        </select>
      </label>
      {showHolidayGroup && (
        <label className="field-group">
          <span className="field-label">Holiday group</span>
          <select
            value={filters.holidayGroup}
            onChange={(event) =>
              onChange({
                ...filters,
                holidayGroup: event.target.value as HolidayGroup | "all",
              })
            }
          >
            <option value="all">All groups{of(counts?.total)}</option>
            <option value="a">Group A{of(counts?.groupA)}</option>
            <option value="b">Group B{of(counts?.groupB)}</option>
            <option value="none">No group{of(counts?.groupNone)}</option>
          </select>
        </label>
      )}
      <fieldset className="person-checks">
        <legend className="field-label">Only people who</legend>
        {check("nights", "Work nights", counts?.nights)}
        {check("weekends", "Work weekends", counts?.weekends)}
        {check(
          "entered",
          "Need availability entered for every shift",
          counts?.entered,
        )}
      </fieldset>
      {on && (
        <div className="people-filter-foot">
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() =>
              onChange(
                activeOnly ? { ...everyone, status: filters.status } : everyone,
              )
            }
          >
            Reset filters
          </button>
        </div>
      )}
    </Popover>
  );
}
